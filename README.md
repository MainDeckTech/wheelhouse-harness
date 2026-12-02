# Wheelhouse test harness

A local stack for testing the yard app and the supplier portal by hand. A control page opens any vendor's or subcontractor's portal in one click, with no email links. It also signs you in to the yard as any user, and resets the data in about 5 seconds.

The harness runs the product code from your own checkout and never changes it. It has its own database and ports, so it can run beside the normal dev stack. Nothing here is deployed anywhere.

## You need

- Docker, with Compose v2.
- These three repos side by side in one folder:

  ```
  repos/
    wheelhouse-docker/        the product
    maindeck-documentation/   the demo data (wheelhouse-docker/demo/seeds)
    wheelhouse-harness/       this repo
  ```

  If yours are elsewhere, set `REPO` or `SEEDS_DIR` in a `harness.local.env` file here. Git doesn't track that file.

## Start

```
./harness up      # first time: builds the images, a few minutes
./harness seed    # loads the demo data and the harness scenarios, about 45 s
```

Then open http://127.0.0.1:5273/__harness/

| Command | What it does |
|---|---|
| `./harness reset` | Puts the data back to just after the seed |
| `./harness save NAME` | Saves the current data as a snapshot |
| `./harness restore NAME` | Restores a saved snapshot |
| `./harness rebuild` | Rebuilds the APIs after you pull API changes |
| `./harness repo PATH` | Runs a different checkout or worktree |
| `./harness down` | Stops the stack and keeps the data |

`./harness help` lists every command. The yard app and the portal reload as you edit them; API changes need `./harness rebuild`.

Everything listens on 127.0.0.1 only. Run it on your own machine, never on a shared server: dev sign-in is on, and the control page can restart its own containers.
