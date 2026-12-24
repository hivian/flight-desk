# Contributing to Flight Desk

Thanks for taking the time. Flight Desk drives a real brokerage account, so changes are held to a simple bar: they are
tested, they never weaken a safety check, and they keep the desk readable.

## Before you start

- **Bugs**: open an issue with the steps, what you expected and what happened. Say which broker mode you were on
  (Simulation, Paper or Live) and paste the engine log around the error (`./desk logs "10 minutes ago"`).
- **Features**: open an issue first to talk it through. A pull request that arrives unannounced with a large change is
  hard to review.
- **Security issues**: never in a public issue. See [SECURITY.md](./SECURITY.md).

## Development setup

You need Node 24 or later. Docker is only needed for IB Gateway and Hermes, not for development.

```bash
git clone https://github.com/hivian/flight-desk.git && cd flight-desk
npm install
npm run engine   # engine on http://127.0.0.1:8650, reloads on change
npm run web      # the page on http://127.0.0.1:5180, with hot reload, /api relayed to the engine
```

Without any IBKR login, the Simulation gives you quotes, fills and an account on real US prices, delayed 15 minutes:
enter a free Alpaca account's keys in the setup or in Settings › Data. The tests never reach Alpaca nor IBKR: they run
on stand-ins under `engine/src/testing/`, a fake Alpaca for the Simulation and an IBKR double (an account in euros, on
margin) for the IB Gateway accounts, both priced by a generated market. Only the tests and `scripts/showcase` may
import that folder: the lint refuses it anywhere else, and the Docker image leaves it out.

## Layout

Everything runs on the trader's machine and listens on it only: in Docker on macOS, Windows or Linux, or the engine as
a service on a Linux machine. [How it works](https://hivian.github.io/flight-desk/#architecture) shows what talks to what.

```
shared/   contract between engine and page (zod), risk maths, texts
engine/   Fastify: routes, live stream (SSE), the trading module (the only writer at the broker),
          SQLite journal, IBKR connector and the Simulation on Alpaca, MCP server for Hermes, the lab
web/      React + Vite + Tailwind: chart, ticket, views
gateway/  the two IB Gateways (Docker, IBC)        hermes/  the Hermes instance, its prompts, the speech servers
```

## Checks

Run them before you open a pull request. CI runs the same ones, and a pull request merges only once they all pass,
the release one included.

```bash
npm run typecheck   # three passes: shared, engine (Node), web (browser)
npm run lint        # oxlint with type-aware rules
npm test            # unit, UI and integration tests
npm run test:e2e    # Chromium against the engine and the tests' broker (npx playwright install chromium once)
```

`npm run test:paper` places real orders on an IBKR **paper** account and is never run in CI.

Tests are told apart by their file name: `*.test.ts(x)` for pure logic and React views, `*.int.test.ts` for a real
database, socket or server, `*.e2e.test.ts` for the browser, `*.paper.test.ts` for the IBKR paper account.

To try your change in the whole Docker install, run `scripts/preprod.sh new` once, then `scripts/preprod.sh direct` after
each edit ([Run by Docker Compose](./docs/OPERATIONS.md#run-by-docker-compose)).

## Conventions

- **TypeScript strict**, no build step on the engine: Node 24 runs the `.ts` files directly.
- **Every environment variable** is read and validated once, in `engine/src/config.ts`.
- **The journal is insert-only**. Orders, executions and notes are never updated or deleted; the database enforces it
  with triggers. A schema change is a new numbered file in `engine/src/db/migrations/`.
- **English only**. A text is written where it is shown; `t()` (`shared/text.ts`) fills in its `{names}`. One with a
  `{count}` needs its singular in `SINGULAR`.
- **Safety checks warn, they do not block**, and they are recorded with the order. Do not turn a warning into a silent
  block, and do not remove one.
- **Comments say why**, not what. Small focused pull requests, titled as a Conventional Commit (`feat(trades): …`,
  `fix(lab): …`): the squash merge keeps the title, and the changelog and version are built from it.
- **Dependencies are updated by hand** (`npm outdated`, then a `build(deps): …` pull request). Dependabot only opens a
  pull request for a known vulnerability.

The design rules are in [docs/DESIGN.md](./docs/DESIGN.md), the operations guide in [docs/OPERATIONS.md](./docs/OPERATIONS.md)
and the assistant in [docs/HERMES.md](./docs/HERMES.md).

## Licence

Flight Desk is licensed under the [GNU AGPL-3.0](./LICENSE). By contributing, you agree that your contribution is
released under the same licence.
