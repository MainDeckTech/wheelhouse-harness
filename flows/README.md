# Flows harness

The yard app and the supplier portal on seeded data, for testing screens and flows by hand. From a control page you can open any vendor's or subcontractor's portal with no email link, sign in to the yard as any user, and reset the data in about 5 seconds.

The harness runs beside the normal dev stack, with its own database, containers and ports. It builds from your product checkout and never writes to it.

## Start

Do the setup in the [repo README](../README.md) first. Then, from this folder:

```
./harness up      # first run builds the images: several minutes
./harness seed    # loads the demo data and the scenarios: about 45 s
```

Open http://127.0.0.1:5273/__harness/

| Address | What is there |
|---|---|
| http://127.0.0.1:5273/__harness/ | The control page |
| http://127.0.0.1:5273/ | The yard app |
| http://127.0.0.1:5274/ | The supplier portal |
| http://127.0.0.1:8135/ | Every email the harness sends (Mailpit) |
| `postgres://harness:harness@127.0.0.1:5442/wheelhouse` | The database |

## The control page

- **Scenarios:** six projects named "Harness 1" to "Harness 6", one for each stage of the ship check flow. Open signs you in to the yard on the right tab of that project.
  1. AR lines ready to generate.
  2. A ship check sent to a vendor.
  3. A go-ahead waiting, where two vendors disagree (40 vs 46 SF).
  4. After the go-ahead: the vendor's RFQ amended, and the others released.
  5. A ship check sent to a subcontractor.
  6. A subcontractor's ship check answered.
- **Supplier Portal:** every vendor and subcontractor invitation in the database, including ones you create in the yard yourself. Open puts you in that supplier's portal on a fresh link. Labelled states sit at the top: ship check to answer or answered, amended, quote in progress, quote submitted, under evaluation, awarded with a PO, link closed, RFQ expired, and the subcontractor package states.
- **Sign in to the yard as:** any user, with no password.
- **Snapshots:** Restore puts the data back. Save keeps the current data under a name, for a state you want to return to.

Most of the data is the commercial demo world, loaded from the docs repo's seed suite. The yard's name and address are Feeney Shipyard's public details; every other row is synthetic. The scenarios are built on top of it through the real yard and portal APIs, as a user would build them.

## Commands

| Command | What it does |
|---|---|
| `./harness reset` | Puts the data back to just after the seed |
| `./harness save NAME` | Saves the current data as a snapshot |
| `./harness restore NAME` | Restores a snapshot, then applies any newer migrations |
| `./harness rebuild` | Rebuilds the APIs after you pull API changes |
| `./harness repo PATH` | Runs a different checkout or worktree |
| `./harness down` | Stops the stack and keeps the data |
| `./harness destroy --yes` | Removes the stack with its data, snapshots and images |

`./harness help` lists the rest. The yard app and the portal reload as you edit them. API changes need `./harness rebuild`, and new seed data needs `./harness seed`.

## Settings

`harness.env` holds the defaults: ports, the default yard user, and where the checkouts are. To change one on your machine only, put the line in `harness.local.env` in this folder; git ignores that file.

If hot reload misses your edits, set `HARNESS_WATCH_POLL=true` there, then run `./harness up`. This happens when the product checkout sits on a Windows drive under WSL.

## Safety

Everything listens on 127.0.0.1 only. Run the harness on your own machine, never on a shared server: dev sign-in is on, and the control page can restart its own containers through the Docker socket. Its passwords and secrets are throwaway values that reach no real system.
