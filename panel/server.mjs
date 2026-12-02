// Harness control page: served on both SPA origins at /__harness/ by the gateway.
// Plain node:http + pg, no framework. Talks to the harness database as its
// owner and to the Docker socket only to stop/start the two API containers
// around a database swap.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const PORT = 5270;
const DB = "wheelhouse";
const SNAP_PREFIX = "snap_";
const YARD = process.env.YARD_ORIGIN;
const PORTAL = process.env.PORTAL_ORIGIN;
const MAIL = process.env.MAIL_ORIGIN;
const PROJECT = process.env.COMPOSE_PROJECT || "whharness";
const API_CONTAINERS = [`${PROJECT}-api-1`, `${PROJECT}-portal-api-1`];

// ── database ────────────────────────────────────────────────────────────────
async function withDb(database, fn) {
  const client = new pg.Client({ database });
  await client.connect();
  try { return await fn(client); } finally { await client.end().catch(() => {}); }
}
const q = (sql, params = []) => withDb(DB, (c) => c.query(sql, params).then((r) => r.rows));
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

// SecureToken.Hash: sha256 hex of the trimmed, lower-cased token.
const tokenHash = (t) => crypto.createHash("sha256").update(t.trim().toLowerCase(), "utf8").digest("hex");
const newToken = () => crypto.randomBytes(32).toString("hex");

// ── docker (unix socket) ────────────────────────────────────────────────────
function docker(method, p) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: "/var/run/docker.sock", method, path: p }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => (res.statusCode < 400 ? resolve(body) : reject(new Error(`docker ${method} ${p}: ${res.statusCode} ${body}`))));
    });
    req.on("error", reject);
    req.end();
  });
}
const eachApi = (verb) => Promise.all(API_CONTAINERS.map((c) => docker("POST", `/containers/${c}/${verb}`)));

async function waitHealthy(url, ms = 90000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(2000) }); if (r.ok) return true; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

const validSnap = (name) => /^[a-z0-9_]{1,40}$/.test(name);

async function listSnapshots() {
  return withDb("postgres", async (c) => (await c.query(
    `SELECT substr(d.datname, $1::int) AS name,
            pg_size_pretty(pg_database_size(d.datname)) AS size,
            shobj_description(d.oid, 'pg_database') AS note
       FROM pg_database d WHERE d.datname LIKE $2 ORDER BY d.datname`,
    [SNAP_PREFIX.length + 1, `${SNAP_PREFIX}%`])).rows);
}

// Copies one database onto another name, with the APIs stopped so nothing is
// connected to either. Database-level grants are not part of a template copy,
// so they are given again.
let busy = false;
async function copyDatabase(from, to, note) {
  if (busy) throw new Error("Another save or restore is running.");
  busy = true;
  try {
    await eachApi("stop?t=5");
    try {
      await withDb("postgres", async (c) => {
        for (const d of [from, to]) {
          await c.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [d]);
        }
        await c.query(`DROP DATABASE IF EXISTS "${to}" WITH (FORCE)`);
        await c.query(`CREATE DATABASE "${to}" TEMPLATE "${from}"`);
        await c.query(`GRANT CONNECT, TEMPORARY ON DATABASE "${to}" TO mdt_app_role, mdt_portal_role`);
        if (note) await c.query(`COMMENT ON DATABASE "${to}" IS ${lit(note)}`);
      });
    } finally {
      await eachApi("start");
    }
    const ok = (await waitHealthy("http://api:3001/health")) && (await waitHealthy("http://portal-api:3002/health"));
    return { ok };
  } finally {
    busy = false;
  }
}

// ── what the page lists ─────────────────────────────────────────────────────
const SHIP_CHECK_COLS = `
       sc.id AS ship_check_id, sc.cancelled_at AS ship_check_cancelled,
       (SELECT count(*) FROM ship_check_lines l WHERE l.ship_check_id = sc.id)::int AS ship_check_lines,
       (SELECT count(DISTINCT a.ship_check_line_id) FROM ship_check_answers a JOIN ship_check_lines l ON l.id = a.ship_check_line_id
          WHERE l.ship_check_id = sc.id)::int AS ship_check_answered,
       (SELECT count(DISTINCT COALESCE(dc.line_item_id, dc.scope_portion_id)) FROM ship_check_decisions dc
          WHERE dc.ship_check_id = sc.id)::int AS ship_check_decided`;

const VENDOR_SQL = `
SELECT i.id, r.rfq_number AS ref, NULL AS title, ve.name AS party, p.name AS project, p.id AS project_id,
       rs.code AS status, r.due_date, r.sent_at, r.response_received_at AS responded_at,
       i.viewed_at, i.declined_at, i.revoked_at, i.token_expires_at, (i.token_expires_at < now()) AS expired,
       (SELECT count(*) FROM rfq_line_items li WHERE li.rfq_id = r.id)::int AS lines,
       ${SHIP_CHECK_COLS},
       hl.label AS harness_label, hl.note AS harness_note
  FROM vendor_invitations i
  JOIN rfqs r          ON r.id = i.rfq_id
  JOIN rfq_statuses rs ON rs.id = r.status_id
  JOIN vendors v       ON v.id = i.vendor_id
  JOIN entities ve     ON ve.id = v.entity_id
  JOIN projects p      ON p.id = r.project_id
  LEFT JOIN ship_checks sc ON sc.rfq_id = r.id
  LEFT JOIN harness_meta.labels hl ON hl.kind = 'vendor' AND hl.invitation_id = i.id
 WHERE p.deleted_at IS NULL
 ORDER BY (hl.label IS NULL), hl.sort, i.created_at DESC`;

const SUB_SQL = `
SELECT i.id, sp.package_number AS ref, sp.title, se.name AS party, p.name AS project, p.id AS project_id,
       ps.code AS status, sp.response_due AS due_date, i.sent_at, NULL::timestamptz AS responded_at,
       NULL::timestamptz AS viewed_at, i.declined_at, i.revoked_at, i.token_expires_at, (i.token_expires_at < now()) AS expired,
       NULL::int AS lines,
       ${SHIP_CHECK_COLS},
       hl.label AS harness_label, hl.note AS harness_note
  FROM sub_invitations i
  JOIN subcontract_packages sp ON sp.id = i.package_id
  JOIN package_statuses ps     ON ps.id = sp.status_id
  JOIN subcontractors s        ON s.id = i.subcontractor_id
  JOIN entities se             ON se.id = s.entity_id
  JOIN projects p              ON p.id = sp.project_id
  LEFT JOIN ship_checks sc ON sc.sub_invitation_id = i.id
  LEFT JOIN harness_meta.labels hl ON hl.kind = 'sub' AND hl.invitation_id = i.id
 WHERE p.deleted_at IS NULL
 ORDER BY (hl.label IS NULL), hl.sort, i.created_at DESC`;

const USERS_SQL = `
SELECT u.email, u.full_name, u.access_level,
       (SELECT count(*) FROM user_roles ur WHERE ur.user_id = u.id)::int AS role_count,
       COALESCE((SELECT string_agg(r.name, ', ' ORDER BY r.sort_order, r.name) FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                  WHERE ur.user_id = u.id), '') AS roles
  FROM users u
 WHERE u.is_active
 ORDER BY (u.email NOT LIKE 'admin@%'), u.access_level, u.full_name`;

const withoutLabels = (sql) => sql
  .replace(/\s*LEFT JOIN harness\.labels[^\n]*/, "")
  .replace("hl.label AS harness_label, hl.note AS harness_note", "NULL AS harness_label, NULL AS harness_note")
  .replace("(hl.label IS NULL), hl.sort, ", "");

async function state() {
  const labels = (await q("SELECT to_regclass('harness_meta.labels') IS NOT NULL AS ok").catch(() => [{ ok: false }]))[0].ok;
  const pick = (sql) => (labels ? sql : withoutLabels(sql));
  const safe = (pr) => pr.catch((e) => ({ error: e.message }));
  const [vendors, subs, users, snapshots, scenarios] = await Promise.all([
    safe(q(pick(VENDOR_SQL))), safe(q(pick(SUB_SQL))), safe(q(USERS_SQL)), safe(listSnapshots()),
    labels ? safe(q(`SELECT hp.project_id, hp.label, hp.note, hp.tab, p.name AS project
                       FROM harness_meta.projects hp JOIN projects p ON p.id = hp.project_id
                      WHERE p.deleted_at IS NULL ORDER BY hp.sort`)) : [],
  ]);
  const health = {};
  await Promise.all([["api", "http://api:3001/health"], ["portal_api", "http://portal-api:3002/health"]].map(async ([k, u]) => {
    try { health[k] = (await fetch(u, { signal: AbortSignal.timeout(2000) })).ok; } catch { health[k] = false; }
  }));
  return { vendors, subs, users, snapshots, scenarios, health, busy, repo: process.env.HARNESS_REPO, defaultUser: process.env.YARD_LOGIN_EMAIL || "admin@hpsr.local", origins: { yard: YARD, portal: PORTAL, mail: MAIL } };
}

// Gives the invitation a fresh link and returns its raw token. With extend,
// an expired link is pushed out 30 days; otherwise its state is left alone,
// so an expired or revoked link shows what the supplier would see.
async function rotate(kind, id, extend) {
  const table = kind === "vendor" ? "vendor_invitations" : "sub_invitations";
  const token = newToken();
  const rows = await q(
    `UPDATE ${table}
        SET portal_token = $2,
            token_expires_at = CASE WHEN $3::bool THEN GREATEST(token_expires_at, now() + interval '30 days') ELSE token_expires_at END
      WHERE id = $1 RETURNING id`, [id, tokenHash(token), !!extend]);
  return rows.length ? token : null;
}

// ── http ────────────────────────────────────────────────────────────────────
const send = (res, code, body, type = "application/json") => {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};
const redirect = (res, to) => { res.writeHead(302, { location: to, "cache-control": "no-store" }); res.end(); };
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { try { r(b ? JSON.parse(b) : {}); } catch { r({}); } }); });
const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);

const signinPage = (email, next) => `<!doctype html><meta charset="utf-8"><title>Signing in</title>
<body style="font:15px system-ui;padding:2rem;color:#334">Signing in as <b>${esc(email)}</b>…
<pre id="e" style="color:#b00;white-space:pre-wrap"></pre>
<script>
fetch("/api/v1/auth/dev/sign-in", {method:"POST",credentials:"include",headers:{"content-type":"application/json"},
  body: JSON.stringify({email: ${JSON.stringify(email)}})})
 .then(async r => { if (r.ok) location.replace(${JSON.stringify(next)}); else document.getElementById("e").textContent = r.status + " " + await r.text(); })
 .catch(e => document.getElementById("e").textContent = String(e));
</script>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname.replace(/^\/__harness/, "") || "/";
  const origin = req.headers["x-harness-origin"];
  try {
    if (req.method === "GET" && (p === "/" || p === "/index.html")) {
      return send(res, 200, await fs.readFile(path.join("/panel/public", "index.html"), "utf8"), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && p === "/api/state") return send(res, 200, await state());

    // Portal links are answered on the portal origin, so the portal SPA there
    // exchanges the token for its own session cookie.
    const open = p.match(/^\/open\/(vendor|sub)\/([0-9a-f-]{36})$/);
    if (req.method === "GET" && open) {
      if (origin !== "portal") return redirect(res, `${PORTAL}${req.url}`);
      const token = await rotate(open[1], open[2], url.searchParams.get("extend") === "1");
      if (!token) return send(res, 404, "No such invitation", "text/plain");
      return redirect(res, `${open[1] === "vendor" ? "/q/" : "/i/"}${token}`);
    }
    if (req.method === "GET" && p === "/signin") {
      if (origin !== "yard") return redirect(res, `${YARD}${req.url}`);
      const email = url.searchParams.get("email") || "";
      const nextRaw = url.searchParams.get("next") || "/";
      const next = nextRaw.startsWith("/") && !nextRaw.startsWith("//") ? nextRaw : "/";
      return send(res, 200, signinPage(email, next), "text/html; charset=utf-8");
    }

    // State-changing calls need the page's own header (a cross-site form
    // cannot send it).
    if (req.method === "POST") {
      if (req.headers["x-harness"] !== "1") return send(res, 403, { error: "missing X-Harness header" });
      const body = await readBody(req);
      if (p === "/api/snapshot") {
        const name = String(body.name || "").toLowerCase();
        if (!validSnap(name)) return send(res, 400, { error: "Name: lower-case letters, digits and _ only." });
        const note = String(body.note || "").trim() || `saved ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`;
        return send(res, 200, await copyDatabase(DB, SNAP_PREFIX + name, note));
      }
      if (p === "/api/restore") {
        const name = String(body.name || "");
        if (!validSnap(name)) return send(res, 400, { error: "bad name" });
        return send(res, 200, await copyDatabase(SNAP_PREFIX + name, DB));
      }
      if (p === "/api/snapshot/delete") {
        const name = String(body.name || "");
        if (!validSnap(name) || name === "seeded") return send(res, 400, { error: "The seeded snapshot stays (harness seed rebuilds it)." });
        await withDb("postgres", (c) => c.query(`DROP DATABASE IF EXISTS "${SNAP_PREFIX + name}" WITH (FORCE)`));
        return send(res, 200, { ok: true });
      }
    }
    send(res, 404, { error: "not found" });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
});

server.listen(PORT, () => console.log(`harness panel on :${PORT}`));
