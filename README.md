<p align="center"><img src="web/public/logo.svg" width="88" alt="Flight Desk logo"></p>
<h1 align="center">Flight Desk</h1>
<p align="center"><strong>The open-source trading desk for Interactive Brokers.</strong><br>
Chart, plan, order and journal on one screen, with the risk measured before every order,<br>and an AI analyst you can <b>talk to</b>, who reads the same chart you do.</p>

<p align="center">
  <a href="https://github.com/hivian/flight-desk/actions/workflows/ci.yml"><img src="https://github.com/hivian/flight-desk/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/hivian/flight-desk/releases"><img src="https://img.shields.io/github/v/release/hivian/flight-desk?sort=semver" alt="Latest release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/licence-AGPL--3.0-blue" alt="Licence AGPL-3.0"></a>
  <a href="https://github.com/hivian/flight-desk/pkgs/container/flight-desk"><img src="https://img.shields.io/badge/docker-ghcr.io-2496ED?logo=docker&logoColor=white" alt="Docker image"></a>
</p>

<p align="center">
  <a href="https://hivian.github.io/flight-desk/">Website</a> ·
  <a href="#what-sets-it-apart">Highlights</a> ·
  <a href="#try-it-in-two-minutes">Try it</a> ·
  <a href="#install">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="./docs/OPERATIONS.md">Docs</a> ·
  <a href="https://github.com/hivian/flight-desk/discussions">Discussions</a>
</p>

<p align="center">
  <a href="https://hivian.github.io/flight-desk/#demo"><img src="docs/media/demo.gif" width="860" alt="Flight Desk in one minute: a plan drawn on the chart, the risk chosen, the order summary, then the performance and the calendar"></a><br>
  <sub><a href="https://hivian.github.io/flight-desk/#demo">▶ Watch the one-minute demo</a> · simulated broker, seeded data</sub>
</p>

## Why Flight Desk

Most platforms make it easy to click *Buy*. Flight Desk makes it easy to trade **the way you planned to**: you draw the
plan on the chart, the size follows the risk you choose, and before anything reaches your broker you see what is at
stake. Every order is kept with the limits measured at that moment, so you can review your decisions, not only
their results. Hermes, an AI analyst on Claude, reads the same desk and talks it through with you, but never places
an order. It all runs on your own machine, against your own Interactive Brokers account: no cloud, no telemetry.

## What sets it apart

### Talk to your desk

Press **Cmd+E** and say what you see. Hermes reads the same chart you do (the bars on screen, your indicators, your
position) and answers **aloud, within seconds**, sentence by sentence, like a trader sitting beside you. Ask him to draw a
level, set a price alert or run a full analysis, and it is on the chart. An exchange like this one:

> **You** (NVDA, 15 min): *What do you make of this pullback?*<br>
> **Hermes**, aloud: *Three clean legs down to the fifty-day, on falling volume. That looks like a pause, not a top. I would want a close back above 115 before buying.*<br>
> **You:** *Draw that level and set an alert on it.*<br>
> **Hermes:** *Done: a line at 115 on your chart, and an alert when the price crosses it.*

English or French. Speech recognition and the voice run on your own machine (any [Wyoming](https://github.com/rhasspy/wyoming)
server); nothing is recorded unless you ask him to note the conversation. Setup: [docs/HERMES.md](docs/HERMES.md#voice-at-the-desk).

<table>
  <tr>
    <td width="55%"><img src="docs/media/plan-and-ticket.webp" alt="A long trade planned on the chart, with the order ticket sized from the risk"></td>
    <td><sub><b>RISK FIRST</b></sub><h3>The plan before the button</h3><p>Drag the entry, the stop and the target on the chart; the quantity follows the risk you choose. Before any order that opens a position you see the loss at the stop, the gain at the target, the money committed and every limit it breaks. No order reaches IBKR without your confirmation, and none is sent twice.</p></td>
  </tr>
  <tr>
    <td><sub><b>AI ANALYST</b></sub><h3>An analyst that draws on your chart</h3><p>Ask Hermes, on Claude, for a standard or Elliott wave reading of the chart in front of you: a verdict, the levels that matter, two scenarios drawn as drawing sets. His trade plan loads into the ticket in one click. Every call is scored against the closes 5 and 20 days later.</p></td>
    <td width="55%"><img src="docs/media/ai-analysis.webp" alt="Hermes Elliott wave analysis of NVDA beside the chart"></td>
  </tr>
  <tr>
    <td width="55%"><img src="docs/media/lab.webp" alt="The lab: the account Hermes traded alone, its curve and its figures"></td>
    <td><sub><b>AI LAB</b></sub><h3>An AI that trades alone, safely</h3><p>Hermes starts from $10,000 and trades the real daily history of forty US stocks on his own, under your limits, on a ledger that never reaches the broker. He revises his strategy from his own numbers, then replays a year out of sample with it frozen.</p></td>
  </tr>
  <tr>
    <td><sub><b>COACHING</b></sub><h3>A month to watch yourself trade</h3><p>For a month no limit blocks an order: every breach is noted with the decision you made. Hermes gives a verdict on each closed trade and a weekly review, then writes a psychological and technical report and proposes the limits and rules that fit how you really trade.</p></td>
    <td width="55%"><img src="docs/media/observation-month.webp" alt="The observation month: limits measured without blocking orders"></td>
  </tr>
  <tr>
    <td width="55%"><img src="docs/media/performance.webp" alt="The performance view: net result, win rate, profit factor and drawdown"></td>
    <td><sub><b>JOURNAL</b></sub><h3>Your record, as IBKR keeps it</h3><p>Fills from the desk, TWS or your phone grouped into trades with net P&amp;L and R; every order frozen in an insert-only journal with the limits measured at that moment. Performance adds TWR and IRR by fiscal year, profit factor, expectancy, drawdown and a P&amp;L calendar.</p></td>
  </tr>
</table>

**And the small things:** a discreet mode that hides every amount for screen sharing; price alerts with a right click;
margin, day loss and earnings alerts on Discord; Bitcoin in the same ticket; stocks by ticker, name or ISIN; a morning
mantra of your own; the whole desk in English or French.

## Try it in two minutes

No IBKR account needed: the image starts on a **simulated broker** with live-looking quotes, fills and an account.

```bash
docker run -d --name flight-desk -p 127.0.0.1:8650:8650 -v flight-desk-data:/app/data ghcr.io/hivian/flight-desk
```

Open **http://localhost:8650**. The *First steps* guide on the chart walks you through opening a stock, planning a
trade, sending it and setting your limits. From a clone, `docker compose up -d --build` does the same.

## Install

For the real thing: your IBKR paper and live accounts, the AI assistant, and the desk running as a service.

**You need** a Linux machine (a mini-PC is plenty) with [Node 24](https://nodejs.org) and
[Docker](https://docs.docker.com/engine/install/), an [Interactive Brokers](https://www.interactivebrokers.com) account,
and, for Hermes only, an [Anthropic API key](https://console.anthropic.com).

```bash
git clone https://github.com/hivian/flight-desk.git && cd flight-desk
./setup.sh
```

`setup.sh` checks the prerequisites, installs the dependencies, writes `.env`, asks for the desk password, starts the two
IB Gateways (paper and live; the logins are asked once and kept in `gateway/secrets`), optionally starts Hermes and
connects it, builds the page and installs the engine as a user service. Run it again after a pull: it skips what is
already done.

Then open **http://127.0.0.1:8650**, log in with the desk password and pick an account in the top-right menu:
**Simulation**, **Paper** or **Live** (type `LIVE` to confirm; log in to IBKR in the gateway window and approve on IBKR
Mobile). A red line runs along the top of the screen while you are on the live account.

Day to day, one command:

```bash
./desk status    # engine, page, gateways, Hermes at a glance
./desk restart   # or start, stop
./desk logs      # follow the engine log
./desk update    # git pull, install, build, restart
```

Manual steps, environment variables, the Flex history and the gateways are in [docs/OPERATIONS.md](./docs/OPERATIONS.md).

## Features

Everything above, plus the chart and order tools you expect from a desk: about twenty indicators, real drawing tools,
bracket and extended-hours orders, a live account view, and the whole interface in English or French.

<details>
<summary><b>The full feature list</b></summary>

### Trading
- **Chart** (KLineChart): 1 minute to 3 months, regular or extended session with pre-market, after-hours and overnight
  prices drawn live, log scale, screenshots.
- **Any instrument IBKR quotes**: stocks by ticker, name or ISIN (Hong Kong board lots included), crypto such as
  BTC.USD; spot metals, continuous futures and cash indices on the chart.
- **About twenty indicators**: VWAP and anchored VWAP, ATR, ADR, relative volume, relative strength, Elliott Wave
  Oscillator, MFI, volume profile, fundamentals; ex-dividend dates, splits and earnings on the chart; templates.
- **Drawing tools**: lines, channels, pitchforks, regression, Fibonacci, rectangles, notes, Elliott waves; an object
  tree to hide, lock, rename and save drawing sets.
- **Position tool and order ticket**: bracket orders dragged on the chart, single orders at market, stop, limit or stop
  limit, partial exits, extended-hours orders, working orders moved on the chart, price alerts.
- **No duplicate order**: each submission carries a key reused on retry.

### Money and risk
- **Live account view**: positions and P&L, working orders from any client (desk, TWS, mobile), fills as they come.
- **Risk check before each order**: trade risk, position size, day loss, trades per day, margin cushion. Warnings,
  recorded with the order, never a silent block.
- **Journal**: insert-only SQLite. Orders frozen at submission, IBKR fills grouped into trades with net P&L and R, on
  top of the Flex history. A shareable picture for each closed trade.
- **Performance**: the account as IBKR reports it, TWR and IRR by fiscal year, win rate, profit factor, expectancy,
  drawdown, Sharpe ratio, result by stock, a P&L calendar.
- **Rules**: risk limits with a log of changes, process rules, an observation month with its report.
- **Morning mantra** (optional, off by default): your own lines, read once a day before the chart. Write them in
  Settings › The desk › Morning mantra, or start from the example (two Warren Buffett quotes and a question). A line
  ending in `?` is answered yes or no before you go in; empty, nothing is shown.

### Hermes, the AI assistant (optional)
[Hermes](https://github.com/NousResearch/hermes-agent) reads the desk through [MCP](https://modelcontextprotocol.io)
and writes back into it. It has **no tool to place, change or cancel an order** on your account.
- **Chart analyses**: a standard or an Elliott wave reading of the chart as you see it, with a verdict, levels,
  scenarios drawn as drawing sets, and a trade plan loaded into the ticket in one click.
- **Live voice** (Cmd+E): talk about the chart in front of you, aloud; Hermes answers within seconds, draws levels,
  sets alerts and launches analyses on request. English or French, speech servers of your choice.
- **Coaching**: a verdict on each trade, a weekly review, the observation month report.
- **Lab**: Hermes trades alone on the real daily history of forty US stocks, on a ledger that never reaches the broker,
  and revises its own strategy from its statistics.
- **Alerts on Discord**: low margin cushion, day loss reached, earnings on a position, IBKR unreachable.

</details>

## How it works

Everything runs on your machine and listens on it only.

![Architecture of Flight Desk](docs/architecture.svg)

```
shared/   contract between engine and page (zod), risk maths, texts (French source, English in i18n-en.ts)
engine/   Fastify: routes, live stream (SSE), the trading module (the only writer at the broker),
          SQLite journal, simulated broker and IBKR connector, MCP server for Hermes, the lab
web/      React + Vite + Tailwind: chart, ticket, views
gateway/  the two IB Gateways (Docker, IBC)        hermes/  the Hermes instance and its prompts
```

More in [docs/HERMES.md](./docs/HERMES.md) (the assistant), [docs/DESIGN.md](./docs/DESIGN.md) (design notes) and
[CLAUDE.md](./CLAUDE.md) (project notes for contributors and coding agents, in French).

## Security

- The desk listens on `127.0.0.1` only, has its own password (scrypt, 12-hour session, lock after 5 failed attempts),
  and refuses requests whose host or origin is not the machine.
- The live account needs the password and an explicit confirmation. There is **no automatic trading**.
- An order prepared on one account never goes to the other; a resend is checked again and never duplicated.
- IB Gateway listens on the machine only, and its credentials stay out of the repository.

To report a vulnerability, see [SECURITY.md](./SECURITY.md).

## Contributing

Issues and pull requests are welcome: start with [CONTRIBUTING.md](./CONTRIBUTING.md). Questions and ideas go to
[Discussions](https://github.com/hivian/flight-desk/discussions).

## Disclaimer

Flight Desk is a tool, not advice. Trading involves the risk of losing money, and you are responsible for every order
you send. The software is provided **as is, without warranty** (see the licence). Flight Desk is not affiliated with,
endorsed by or sponsored by Interactive Brokers. Try it on the simulated broker and a paper account first.

## Licence

[GNU AGPL-3.0](./LICENSE). You may use, modify and share it; if you run a modified version for others over a network,
you must share your changes under the same licence.
