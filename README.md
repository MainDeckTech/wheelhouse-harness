# Wheelhouse harnesses

Local test harnesses for Wheelhouse. Each harness is a folder that starts its own stack on your machine, loads known data, and gets you straight to the screen or flow you want to test.

A harness reads the product code from your checkout and never changes it. Nothing in this repo is deployed, and the product repo never refers to it.

## Harnesses

| Folder | What it is for | Ports (127.0.0.1) |
|---|---|---|
| [flows/](flows/) | The yard app and the supplier portal on seeded data. A control page opens any vendor's or subcontractor's portal, signs you in as any user, and resets the data in seconds. | 5273, 5274, 8135, 5442 |

## Setup

You need:

- Docker with Compose v2, and bash. Linux and macOS work as they are. On Windows, run everything from WSL 2: Git Bash and PowerShell are not supported.
- This repo checked out next to the product and docs repos:

  ```
  repos/
    wheelhouse-docker/        the product
    maindeck-documentation/   the docs repo, for the demo seed suite
    wheelhouse-harness/       this repo
  ```

If your checkouts live somewhere else, copy `local.env.example` to `local.env` and set the paths there. Every harness reads that file, and git ignores it.

Then follow the README in the harness's folder.

### Keeping your dev checkout where it is

A harness runs whatever commit your product checkout is on. If your dev stack has to stay on an older commit, give the harness its own worktree instead of moving your checkout:

```
git -C ../wheelhouse-docker fetch origin
git -C ../wheelhouse-docker worktree add --track -b harness-main ../wheelhouse-harness-src origin/main
```

Set `WHEELHOUSE_REPO=../wheelhouse-harness-src` in `local.env`. To update it later, run `git -C ../wheelhouse-harness-src pull`, then the harness's `rebuild`.

## Adding a harness

Each harness:

- lives in its own folder, with a `README.md` and a `harness` script whose `help` lists every command;
- uses its own compose project, named `wh-<folder>`, so its containers, images and volumes never mix with another stack's;
- takes ports from the range 5270–5299 or 8130–8149, or 5440–5449 for a database, binds them to 127.0.0.1 only, and records them in the table above;
- mounts the product checkout read-only, or builds images from it; it never writes into a product or docs repo;
- uses throwaway credentials marked "not for production", and the dev keys the product repo already holds;
- keeps machine-specific settings in untracked `*.local.env` files.

Never put customer data in this repo: no Feeney files, QuickBooks exports or vessel files. Seed from the docs repo's demo suite, or generate the data in the harness.

Keep the docs for a harness in its README. Specs and briefs belong in the documentation repo.
