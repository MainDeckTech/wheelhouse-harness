// Harness scenarios, built on top of the commercial demo world by driving the
// real yard and portal APIs (the sequence MDT.Tests ShipCheckEndToEndTests
// proves). SQL is used only where the product has no API: marking a line AR
// (only an import does that), setting a project active, and giving a portal
// invitation a link. Runs inside the panel container: `./harness seed` calls it.
import crypto from "node:crypto";
import pg from "pg";

const API = "http://api:3001/api/v1";
const PORTAL = "http://portal-api:3002/api/v1/portal";
const YARD_USER = process.env.HARNESS_YARD_USER || "admin@hpsr.local";

const db = new pg.Client({ database: "wheelhouse" });
await db.connect();
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

const log = (s) => console.log(`   ${s}`);
const inDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

// ── HTTP ────────────────────────────────────────────────────────────────────
async function call(base, method, path, body, headers = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 800)}`);
  const json = text ? JSON.parse(text) : {};
  return { data: json.data ?? json, res };
}

const signin = await call(API, "POST", "/auth/dev/sign-in", { email: YARD_USER });
const auth = { authorization: `Bearer ${signin.data.access_token}` };
const yard = async (method, path, body) => (await call(API, method, path, body, auth)).data;

// The portal as the supplier's browser: a fresh link, its session cookie, and
// the invitation header the portal SPA sends.
const sha = (t) => crypto.createHash("sha256").update(t.trim().toLowerCase()).digest("hex");
async function portalAs(kind, invitationId) {
  const token = crypto.randomBytes(32).toString("hex");
  const table = kind === "vendor" ? "vendor_invitations" : "sub_invitations";
  await db.query(`UPDATE ${table} SET portal_token = $2 WHERE id = $1`, [invitationId, sha(token)]);
  const { res } = await call(PORTAL, "POST", kind === "vendor" ? "/vendor/session" : "/session", { token });
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const h = { cookie, "X-Portal-Invitation": invitationId };
  return async (method, path, body) => (await call(PORTAL, method, path, body, h)).data;
}

// ── labels the control page shows ───────────────────────────────────────────
await db.query(`
  CREATE SCHEMA IF NOT EXISTS harness_meta;
  CREATE TABLE IF NOT EXISTS harness_meta.labels (
    kind TEXT NOT NULL CHECK (kind IN ('vendor', 'sub')),
    invitation_id UUID NOT NULL,
    label TEXT NOT NULL,
    note TEXT,
    sort INT NOT NULL,
    PRIMARY KEY (kind, invitation_id));
  CREATE TABLE IF NOT EXISTS harness_meta.projects (
    project_id UUID PRIMARY KEY, label TEXT NOT NULL, note TEXT, tab TEXT, sort INT NOT NULL);
  TRUNCATE harness_meta.labels, harness_meta.projects;`);
let sort = 0;
const label = (kind, invitationId, text, note) => invitationId && db.query(
  "INSERT INTO harness_meta.labels VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING", [kind, invitationId, text, note ?? null, ++sort]);
const labelProject = (projectId, text, note, tab = "ship-checks") => db.query(
  "INSERT INTO harness_meta.projects VALUES ($1, $2, $3, $4, $5)", [projectId, text, note ?? null, tab, ++sort]);

// ── the shared shape: a hull project with AR lines ──────────────────────────
const idOf = async (table, name) => {
  const row = await one(`SELECT t.id FROM ${table} t JOIN entities e ON e.id = t.entity_id WHERE e.name = $1`, [name]);
  if (!row) throw new Error(`no seeded ${table} row named ${name}`);
  return row.id;
};
const STEEL = ["Mobile Bay Steel & Plate", "Golden Triangle Steel", "Chandeleur Pipe & Steel"];
const SUBS = ["Hudson Valley Blast & Coat LLC", "Saugerties Coatings Inc."];
const [steelA, steelB, steelC] = await Promise.all(STEEL.map((n) => idOf("vendors", n)));
const [subX, subY] = await Promise.all(SUBS.map((n) => idOf("subcontractors", n)));

let hull = 300;
async function hullProject(title) {
  hull += 1;
  const p = await yard("POST", "/projects", {
    name: `Harness ${title}`, project_type: "DD", vessel_name: `Barge HP-${hull}`, hull_number: `HP-${hull}`,
    shipyard: "Feeney Shipyard", availability_start: inDays(-7), availability_end: inDays(60),
    description: "Built by the local test harness.", customer: "Harness Marine LLC",
  });
  await db.query("UPDATE projects SET status_id = (SELECT id FROM project_statuses WHERE code = 'active') WHERE id = $1", [p.id]);

  const deck = await yard("POST", `/projects/${p.id}/work-items`, {
    title: "Main deck plate renewal, frames 40-52", description: "Crop and renew wasted deck plate and stiffeners.", priority: "high",
  });
  const coat = await yard("POST", `/projects/${p.id}/work-items`, {
    title: "Hull blast and coat, wind and water band", description: "Blast to SA 2.5 and apply two-coat epoxy.", priority: "medium",
  });
  const line = async (wi, pn, description, qty, unit, category, ar) => {
    const l = await yard("POST", `/projects/${p.id}/line-items`, {
      part_number: pn, description, work_item_id: wi, quantity: ar ? 1 : qty, unit, category_code: category,
    });
    if (ar) {
      await db.query(`UPDATE line_items SET quantity = 0, quantity_label = $2,
                        quantity_basis_id = (SELECT id FROM quantity_bases WHERE code = 'as_required')
                      WHERE id = $1`, [l.id, ar]);
    }
    return l.id;
  };
  const lines = {
    plate:   await line(deck.id, `HP${hull}-PL-38`, "Steel plate ABS Gr A, 3/8 in, crop and renew", 0, "SF", "hull-structure", "AR"),
    flatbar: await line(deck.id, `HP${hull}-FB-3`, "Flat bar 3 x 3/8 in, deck stiffeners", 0, "LF", "hull-structure", "AR"),
    rod:     await line(deck.id, `HP${hull}-WR-7018`, "Welding rod E7018, 1/8 in", 50, "LB", "consumables"),
    epoxy:   await line(coat.id, `HP${hull}-EP-2`, "Epoxy hull coating, two-coat system", 0, "GAL", "coatings", "AR"),
    grit:    await line(coat.id, `HP${hull}-AB-30`, "Abrasive, coal slag 30/60", 200, "BAG", "coatings"),
  };
  return { project: p.id, deck: deck.id, coat: coat.id, lines };
}

const invitationOf = async (rfqId) => (await one("SELECT id FROM vendor_invitations WHERE rfq_id = $1", [rfqId]))?.id;
const rfqOf = (made, vendor) => made.rfqs.find((r) => r.vendor_id === vendor).id;
const lineByPn = (lines, key) => lines.find((l) => (l.part_number || "").includes(key));

// Vendor Matching's Generate: A (and B when both) asked to ship check the
// deck's two AR lines; the rest staged on all three deck lines (held).
async function generate(w, askB) {
  const asked = (v) => ({ vendor_id: v, line_item_ids: [w.lines.rod], cui_required: false,
    ship_check_line_item_ids: [w.lines.plate, w.lines.flatbar] });
  const staged = (v) => ({ vendor_id: v, line_item_ids: [w.lines.rod, w.lines.plate, w.lines.flatbar], cui_required: false });
  return yard("POST", "/rfqs/batch", {
    project_id: w.project, cui_required: false, line_item_ids: [], due_date: inDays(14),
    rfqs: [asked(steelA), askB ? asked(steelB) : staged(steelB), staged(steelC)],
  });
}

async function answerVendorShipCheck(portal, w, plate, who, note) {
  const check = await portal("GET", "/vendor/ship-check");
  await portal("POST", "/vendor/ship-check", {
    answers: [
      { ship_check_line_id: lineByPn(check.lines, "PL-38").id, quantity: plate, unit: "SQFT" },
      { ship_check_line_id: lineByPn(check.lines, "FB-3").id, quantity: 120, unit: "LF" },
    ],
    notes: [{ work_item_id: w.deck, note }],
    answered_by_name: who,
  });
}

// ── 1. ready to generate ────────────────────────────────────────────────────
{
  const w = await hullProject("1 Ready to generate");
  await labelProject(w.project, "Start a ship check from Vendor Matching",
    "AR lines on two work items, no RFQs yet: mark who is asked to ship check, then Generate.", "vendor-matching");
  log("1 ready to generate");
}

// ── 2. vendor ship check sent, not answered ─────────────────────────────────
{
  const w = await hullProject("2 Vendor ship check sent");
  const made = await generate(w, false);
  await yard("POST", `/rfqs/${rfqOf(made, steelA)}/send`);
  await labelProject(w.project, "Ship check out, waiting on the vendor",
    "Ship checks tab: one request Sent; the other two RFQs held.");
  await label("vendor", await invitationOf(rfqOf(made, steelA)), "Ship check to answer",
    "The RFQ with its Ship Check section: state quantities, part numbers, descriptions.");
  log("2 vendor ship check sent");
}

// ── 3. two vendors answered differently: the go-ahead ───────────────────────
{
  const w = await hullProject("3 Go-ahead waiting");
  const made = await generate(w, true);
  for (const [v, plate, who, note] of [
    [steelA, 40, "Pat aboard", "Wasted past the frame both sides"],
    [steelB, 46, "Lee, estimator", "Includes the doubler at frame 47"],
  ]) {
    const rfq = rfqOf(made, v);
    await yard("POST", `/rfqs/${rfq}/send`);
    const inv = await invitationOf(rfq);
    await answerVendorShipCheck(await portalAs("vendor", inv), w, plate, who, note);
    await label("vendor", inv, "Ship check answered", `Answered plate ${plate} SF; the yard's go-ahead is pending.`);
  }
  await labelProject(w.project, "Go-ahead: two answers disagree",
    "Needs action → ship check go-ahead. Plate: 40 SF vs 46 SF; pick one per line or type your own.");
  log("3 go-ahead waiting");
}

// ── 4. after the go-ahead: amended vendor, released RFQs ────────────────────
{
  const w = await hullProject("4 After go-ahead");
  const made = await generate(w, false);
  const rfqA = rfqOf(made, steelA);
  await yard("POST", `/rfqs/${rfqA}/send`);
  const invA = await invitationOf(rfqA);
  const portal = await portalAs("vendor", invA);
  await answerVendorShipCheck(portal, w, 40, "Pat aboard", "Wasted past the frame both sides");
  const { lines } = await portal("GET", "/vendor/rfq");
  const price = { "PL-38": 18.5, "FB-3": 6.25, "WR-7018": 4.1 };
  await portal("POST", "/vendor/quote", {
    items: lines.map((l) => ({
      rfq_line_item_id: l.id, lead_time_days: 5,
      unit_price: price[Object.keys(price).find((k) => (l.part_number || "").includes(k))] ?? 10,
    })),
    valid_until: inDays(30), notes: "Plate from stock in Mobile.",
  });
  // The yard goes ahead with its own plate number (44 SF, not the vendor's
  // 40) and the vendor's flat bar, then sends the two released RFQs.
  const items = await yard("GET", `/projects/${w.project}/ship-checks/go-ahead`);
  const decisions = items.map((i) => (i.line_item_id === w.lines.plate
    ? { line_item_id: i.line_item_id, quantity: 44 }
    : { line_item_id: i.line_item_id, answer_id: i.prefill_answer_id }));
  await yard("POST", `/projects/${w.project}/ship-checks/go-ahead`, { decisions });
  await yard("POST", "/rfqs/send", { ids: [rfqOf(made, steelB), rfqOf(made, steelC)] });
  await labelProject(w.project, "Go-ahead given",
    "The yard took 44 SF of plate (the vendor said 40): the ship-check vendor's RFQ is amended and the held RFQs went out.");
  await label("vendor", invA, "Amended after go-ahead", "The yard changed plate to 44 SF: re-price only that line.");
  await label("vendor", await invitationOf(rfqOf(made, steelB)), "Released after ship check",
    "Sent once the go-ahead filled the AR quantities.");
  log("4 after go-ahead");
}

// ── 5 and 6. subcontractor ship checks ──────────────────────────────────────
for (const answered of [false, true]) {
  const w = await hullProject(answered ? "6 Sub ship check answered" : "5 Sub ship check sent");
  // Answers 201 with the new portion's id as its data.
  const serviceId = await yard("POST", `/subcontracting/work-items/${w.coat}/portions`, {
    portion_label: "Blast and coat hull, wind and water band", description: "Blast SA 2.5, two coats epoxy, stripe coat welds.",
  });
  const pkg = await yard("POST", "/subcontracting/packages", {
    project_id: w.project, title: "Hull blast and coat", mode: "firm", portion_ids: [serviceId], response_due: inDays(21),
    invitations: [
      { subcontractor_id: subX, portion_ids: [serviceId], ship_check_portion_ids: [serviceId] },
      { subcontractor_id: subY, portion_ids: [serviceId] },
    ],
  });
  await yard("POST", `/subcontracting/packages/${pkg.id}/solicit`);
  const invX = (await one("SELECT id FROM sub_invitations WHERE package_id = $1 AND subcontractor_id = $2", [pkg.id, subX])).id;
  if (answered) {
    const portal = await portalAs("sub", invX);
    const view = await portal("GET", "/package");
    const answers = view.ship_check.lines.map((l) => (l.kind === "service"
      ? { ship_check_line_id: l.id, quantity: 3200, unit: "SQFT" }
      : { ship_check_line_id: l.id, quantity: 140, unit: "GAL" }));
    await portal("POST", "/ship-check", { answers, notes: [{ work_item_id: w.coat, note: "Pitting heavier aft of frame 60" }] });
    await labelProject(w.project, "Sub ship check answered", "Needs action → go-ahead on the sub's numbers (3,200 SF, 140 GAL).");
    await label("sub", invX, "Sub ship check answered", "Answered; waiting for the yard's go-ahead.");
  } else {
    await labelProject(w.project, "Sub ship check out", "Package solicited to the ship-check sub only; the other invitation is held.");
    await label("sub", invX, "Sub ship check to answer", "The package with its Ship Check section (the service's area and the AR line).");
  }
  log(answered ? "6 sub ship check answered" : "5 sub ship check sent");
}

// ── a quote half done: a seeded fresh RFQ with a saved draft ────────────────
{
  const row = await one(`
    SELECT i.id FROM vendor_invitations i JOIN rfqs r ON r.id = i.rfq_id JOIN rfq_statuses rs ON rs.id = r.status_id
     WHERE rs.code = 'sent' AND i.revoked_at IS NULL AND i.viewed_at IS NULL
       AND (SELECT count(*) FROM rfq_line_items li WHERE li.rfq_id = r.id) >= 3
       AND r.project_id NOT IN (SELECT project_id FROM harness_meta.projects)
     ORDER BY r.sent_at DESC LIMIT 1 OFFSET 1`);
  if (row) {
    const portal = await portalAs("vendor", row.id);
    const { lines } = await portal("GET", "/vendor/rfq");
    const draft = { lines: {}, valid_until: inDays(30), validity_mode: "overall", notes: "", vendor_reference: "Q-HARNESS-17" };
    lines.forEach((l, n) => {
      draft.lines[l.id] = n < Math.ceil(lines.length / 2)
        ? { unit_price: String(12 + n * 3.5), lead_time_days: "7", availability_status: "", notes: "", no_quote: false }
        : { unit_price: "", lead_time_days: "", availability_status: "", notes: "", no_quote: false };
    });
    await portal("PUT", "/vendor/draft", draft);
    await label("vendor", row.id, "Quote in progress", "A saved draft with half the lines priced: finish and submit.");
  } else log("(no seeded fresh RFQ to draft a quote on)");
}

// ── seeded states worth a click ─────────────────────────────────────────────
// From the demo world only, never the harness's own projects.
const unlabelled = (projectOf) => `NOT EXISTS (SELECT 1 FROM harness_meta.labels l WHERE l.invitation_id = i.id)
  AND ${projectOf} NOT IN (SELECT project_id FROM harness_meta.projects)`;
const pickVendor = (where) => one(`
  SELECT i.id FROM vendor_invitations i JOIN rfqs r ON r.id = i.rfq_id JOIN rfq_statuses rs ON rs.id = r.status_id
   WHERE ${where} AND ${unlabelled("r.project_id")} ORDER BY r.sent_at DESC NULLS LAST LIMIT 1`);
const pickSub = (where) => one(`
  SELECT i.id FROM sub_invitations i JOIN subcontract_packages sp ON sp.id = i.package_id
    JOIN package_statuses ps ON ps.id = sp.status_id
   WHERE ${where} AND i.sent_at IS NOT NULL AND ${unlabelled("sp.project_id")} ORDER BY i.sent_at DESC LIMIT 1`);

const seeded = [
  ["vendor", "rs.code = 'sent' AND i.viewed_at IS NULL AND i.revoked_at IS NULL", "RFQ sent, never opened", "The vendor's first look at a fresh RFQ."],
  ["vendor", "rs.code = 'quoted' AND i.revoked_at IS NULL", "Quote submitted", "Revise the quote, extend validity, ask a question."],
  ["vendor", "rs.code = 'awarded' AND i.revoked_at IS NULL AND EXISTS (SELECT 1 FROM purchase_orders po WHERE po.rfq_id = r.id)", "Awarded, PO issued", "Purchase orders: report a shipment, upload an invoice."],
  ["vendor", "rs.code = 'evaluated' AND i.revoked_at IS NULL", "Quote under evaluation", "Quoted; the yard is comparing."],
  ["vendor", "i.revoked_at IS NOT NULL", "Link closed", "What a vendor sees once the link is revoked (award went elsewhere)."],
  ["vendor", "rs.code = 'expired'", "RFQ expired", "Past its due date without a quote."],
  ["sub", "ps.code = 'solicited' AND i.declined_at IS NULL AND NOT EXISTS (SELECT 1 FROM ship_checks sc WHERE sc.sub_invitation_id = i.id)", "Package open for bids", "Read the scope, ask a question, bid."],
  ["sub", "ps.code = 'amended'", "Amendment to acknowledge", "The package changed after it went out."],
  ["sub", "ps.code = 'bids_received'", "Bids in", "The package after bids were received."],
  ["sub", "ps.code = 'awarded'", "Package awarded", "The sub's view of an awarded package."],
];
for (const [kind, where, text, note] of seeded) {
  const row = await (kind === "vendor" ? pickVendor(where) : pickSub(where));
  if (row) await label(kind, row.id, text, note);
  else log(`(no seeded ${kind} invitation for "${text}")`);
}

// Seeded links are pushed out so none has quietly expired by the time you click.
await db.query("UPDATE vendor_invitations SET token_expires_at = GREATEST(token_expires_at, now() + interval '60 days') WHERE revoked_at IS NULL");
await db.query("UPDATE sub_invitations SET token_expires_at = GREATEST(token_expires_at, now() + interval '60 days') WHERE revoked_at IS NULL");

const counts = await one("SELECT (SELECT count(*) FROM harness_meta.labels)::int AS labels, (SELECT count(*) FROM harness_meta.projects)::int AS projects");
log(`${counts.projects} harness projects, ${counts.labels} labelled portal links`);
await db.end();
