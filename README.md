<p align="center"><img src="web/public/logo.svg" width="88" alt="Flight Desk logo"></p>
<h1 align="center">Flight Desk</h1>
<p align="center"><strong>The open-source trading desk for Interactive Brokers.</strong><br>
Plan on the chart, size from your risk, keep every decision: the discipline TWS and TradingView leave to you.<br>
Chart, plan, order and journal on one screen, wired to your own IBKR account,<br>and an AI analyst you can <b>talk to</b>.</p>

<p align="center">
  <a href="https://github.com/hivian/flight-desk/actions/workflows/ci.yml"><img src="https://github.com/hivian/flight-desk/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/hivian/flight-desk/releases"><img src="https://img.shields.io/github/v/release/hivian/flight-desk?sort=semver" alt="Latest release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/licence-AGPL--3.0-blue" alt="Licence AGPL-3.0"></a>
  <a href="https://github.com/hivian/flight-desk/pkgs/container/flight-desk"><img src="https://img.shields.io/badge/docker-ghcr.io-2496ED?logo=docker&logoColor=white" alt="Docker image"></a>
</p>

<p align="center">
  <sub>Works with <a href="https://www.interactivebrokers.com">Interactive Brokers</a> · <a href="https://github.com/NousResearch/hermes-agent">Hermes Agent</a> · <a href="https://www.anthropic.com/claude">Claude</a></sub>
</p>

<p align="center">
  <a href="https://hivian.github.io/flight-desk/">Website</a> ·
  <a href="#talk-to-your-desk">Highlights</a> ·
  <a href="#try-it-in-two-minutes">Try it</a> ·
  <a href="#install">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="#limits">Limits</a> ·
  <a href="./docs/OPERATIONS.md">Docs</a> ·
  <a href="https://github.com/hivian/flight-desk/discussions">Discussions</a>
</p>

<p align="center">
  <a href="https://hivian.github.io/flight-desk/#demo"><img src="docs/media/demo.gif" width="860" alt="Talking to the desk: the trader says he is afraid to miss a bounce on NVDA; Hermes names the fear of missing out and asks for a close above a level first; asked for his full analysis, he launches it, and its levels land on the chart and its reading in his window"></a><br>
  <sub><a href="https://hivian.github.io/flight-desk/#demo">▶ Watch the trailer (1 min 45)</a> · simulated broker, seeded data, the voice scene replayed</sub>
</p>

Most platforms make it easy to click *Buy*. Flight Desk makes it easy to trade **the way you planned to**: the plan is
drawn on the chart, the size follows your risk, and you see what is at stake before anything reaches IBKR. It runs on
your own machine, macOS, Windows or Linux, against your own account: no cloud, no telemetry.

## Talk to your desk

Press **Cmd+E** (**Ctrl+E** on Linux and Windows) and talk. Hermes sees the chart you see and answers aloud within seconds.

Tell him how you feel about the market. He reads the chart and you, the experienced trader beside you: he names the
bias you may not see (the fear of missing out, the urge to win a loss back), and he pushes back when you are about to rush.

Ask, and he drives the desk: brings up a stock or a watchlist, adds an indicator, draws a level, sets an alert, runs a
full analysis, keeps a note of the conversation in your journal, or prepares an order in the ticket, sized by your risk. He never sends it: you do. Talk over him and he
stops at once to hear you out.

> **You** (NVDA, 15 min): *I feel it's about to bounce. I don't want to miss it.*<br>
> **Hermes:** *That's the fear of missing out talking. Three legs down to the fifty-day, and nothing has turned yet. Let it prove you right first: a close back above 115.*<br>
> **You:** *You're right. Draw that level and set an alert on it.*<br>
> **Hermes:** *Done: a line at 115, and an alert when the price crosses it.*<br>
> **You** (once it has closed above): *Buy it at 115, stop 110, target 128.*<br>
> **Hermes:** *49 shares, 245 euros at risk. The ticket is waiting for you.*

English or French; speech recognition and the voice run on your own machine ([setup](docs/HERMES.md#voice-at-the-desk)).

<table>
  <tr>
    <td width="50%"><img src="docs/media/plan-and-ticket.webp" alt="A long trade planned on the chart, with the order ticket sized from the risk"><br><b>Plan and ticket</b></td>
    <td width="50%"><img src="docs/media/order-summary.webp" alt="The order summary: loss at the stop, gain at the target, limits broken"><br><b>Before you send</b></td>
  </tr>
  <tr>
    <td><img src="docs/media/voice.webp" alt="Hermes at the desk: the analysis he was asked for by voice, its levels drawn on the chart and his reading in his window"><br><b>Hermes, the analyst</b></td>
    <td><img src="docs/media/lab.webp" alt="The lab: the account Hermes traded alone, its curve and its figures"><br><b>The AI lab</b></td>
  </tr>
  <tr>
    <td><img src="docs/media/observation-month.webp" alt="The observation month: limits measured without blocking orders"><br><b>Observation month</b></td>
    <td><img src="docs/media/performance.webp" alt="The performance view: net result, win rate, profit factor and drawdown"><br><b>Performance</b></td>
  </tr>
  <tr>
    <td><img src="docs/media/setups.webp" alt="Performance by setup, and what each mistake tagged on the trades cost in R"><br><b>By setup</b></td>
    <td><img src="docs/media/scanner.webp" alt="IBKR's scanner in the watchlist's place: the day's top gainers in the US"><br><b>Scanner</b></td>
  </tr>
</table>

## Try it in two minutes

No IBKR account needed: the image starts on a **simulated broker** with live-looking quotes, fills and an account.

```bash
docker run -d --name flight-desk -p 127.0.0.1:8650:8650 -v flight-desk-data:/app/data ghcr.io/hivian/flight-desk
```

Open **http://localhost:8650**. A short setup creates the desk's account (a first name and a password), then picks the
broker, your risk limits and the optional data keys. The *First steps* guide on the chart then walks you through
opening a stock, planning a trade, sending it and setting your limits.

## Install

For the real thing: your IBKR paper and live accounts and the AI assistant. Docker is all it takes, on macOS, Windows or
Linux; no Linux machine is needed. On a Linux machine that stays on, the engine can also run as a service.

### With Docker, on macOS, Windows or Linux

**You need** [Docker](https://docs.docker.com/get-docker/) (Docker Desktop on macOS and Windows), an
[Interactive Brokers](https://www.interactivebrokers.com) account, and, for Hermes, an
[Anthropic API key](https://console.anthropic.com).

```bash
git clone https://github.com/hivian/flight-desk.git && cd flight-desk
docker compose up -d
```

The first start builds the desk from the clone, a few minutes. Then open **http://localhost:8650**. The page creates the desk's account, then asks for your IBKR **paper** login and your
Anthropic key, and Discord if you want it: nothing to type in a terminal or a file. They stay on your machine, in a
Docker volume, and are never shown again. The live account opens from the account menu, in IB Gateway's window. One
compose file runs the desk, the two IB Gateways, Hermes and the run that sets him up; `COMPOSE_PROFILES=voice` in an
`.env` beside it adds the voice at the desk (about 4 GB of memory more). To update: `git pull && docker compose pull &&
docker compose up -d --build`.

The desk restarts the gateways and Hermes when it needs to, through a proxy that lets it read their logs and restart
them, and nothing else ([deploy/docker-api-proxy.cfg](./deploy/docker-api-proxy.cfg)).

### Or, on a Linux machine, as a service

Optional, for a machine that stays on: the engine as a user service, the gateways and Hermes in Docker.

**You need** a Linux machine (a mini-PC is plenty) with [Node 24](https://nodejs.org) and
[Docker](https://docs.docker.com/engine/install/), an [Interactive Brokers](https://www.interactivebrokers.com) account,
and, for Hermes only, an [Anthropic API key](https://console.anthropic.com).

```bash
git clone https://github.com/hivian/flight-desk.git && cd flight-desk
./setup.sh
```

`setup.sh` checks the prerequisites, installs the dependencies, writes `.env`, starts the two
IB Gateways (paper and live; the logins are asked once and kept in `gateway/secrets`), optionally starts Hermes (Discord
optional) and the voice at the desk and connects them, builds the page and installs the engine as a user service. Run it again after a pull: it skips what is
already done.

Then open **http://127.0.0.1:8650**: the page creates the desk's account and walks you through the broker, your risk
limits and the data keys. The first to open a desk without its account creates it: do so before exposing the desk
beyond this machine. The account menu, top right, switches between **Simulation**, **Paper** and **Live** (log in to
IBKR in the gateway window and approve on IBKR Mobile). A red line runs along the top of the screen while you are on
the live account.

Day to day, one command:

```bash
./desk status    # engine, page, gateways, Hermes at a glance
./desk restart   # or start, stop
./desk logs      # follow the engine log
./desk update    # git pull, install, build, restart
```

Manual steps, environment variables, the Flex history and the gateways are in [docs/OPERATIONS.md](./docs/OPERATIONS.md).

## Features

**Trading**
- **Chart**: 1 minute to 1 year, extended hours drawn live, about twenty indicators (anchored VWAP, volume profile,
  relative strength, Elliott Wave Oscillator…), drawing tools with an object tree.
- **Stocks and Bitcoin**: stocks and ETFs priced in euros, dollars, pounds (London's pence included), Swiss francs,
  Canadian and Australian dollars, Swedish, Danish and Norwegian kroner, yen or Hong Kong dollars (US exchanges,
  Euronext, Xetra, London, Zurich, Toronto, Stockholm, Copenhagen, Oslo, Sydney, Tokyo, Hong Kong), by ticker, name or
  ISIN, and Bitcoin. Metals, futures, indices and stocks priced in other currencies (Singapore, Johannesburg…) on the
  chart only; no options, futures or forex orders.
- **Scanner**: IBKR's top gainers and losers, most active, unusual volume and 52-week highs and lows on US, Paris,
  Xetra and Hong Kong stocks, in the watchlist panel: a click opens the chart, another adds the stock to a list.
- **Orders from the plan**: entry, stop and target dragged on the chart, the quantity from the risk you choose;
  brackets, market, stop, limit, stop-limit, trailing stops, day or good-till-cancelled, extended hours, partial exits.
- **Risk check before each order**: trade risk, position size, day loss, trades per day, margin cushion. A warning
  recorded with the order, never a silent block; no order is sent twice. The day runs from midnight in the desk's time
  zone, not on IBKR's clock (which keeps a US stock's day until near 6 a.m. in Paris): its P&L, in the top bar and in the
  day loss, is measured on the account's value, IBKR's live P&L moving it between two account summaries, so a deposit
  or a withdrawal during the day counts in it. Optional day lock: once the day's loss or its number of trades is
  reached, new entries stop until midnight, the ticket says why; exits, stops and cancels still go.

**Record**
- **Journal**: insert-only; each order frozen with the limits of that moment, fills from any client grouped into trades
  with net P&L and R. Each trade takes a setup from your own list, picked in the ticket or set afterwards for a trade
  placed elsewhere, and the mistakes you tag once it closes.
- **Performance**, as IBKR reports it: TWR and IRR by fiscal year, win rate, profit factor, expectancy, drawdown, a P&L
  calendar, the results by setup and what each mistake cost in R.
- **Imported statements**: a Fortuneo PEA or a DeGiro account, read from their CSV exports and kept apart from the IBKR
  account (Performance › Imported statements): trades, cash, costs, positions at cost.
- **Rules**: risk limits and the day lock with a change log, process rules, your setups and mistakes, and an observation
  month that blocks nothing, the lock included, and ends in a report.

**Hermes** (optional, on Claude, through [Hermes Agent](https://github.com/NousResearch/hermes-agent) and MCP)
- **Analyses**: standard, Elliott wave or fundamental (with the Eulerpool key), levels and scenarios drawn on the chart, a plan loaded into the ticket; every
  swing call scored 5 and 20 days later against the S&P 500, and each plan on whether its target or its stop came first.
- **Coaching**: a verdict on each trade with the mistakes he sees from your list, and his journal, one page of everything he writes for you, in sections: the daily signal,
  a note per stock, the weekly and observation month reviews, the notes of your conversations at the desk. A note about a stock also shows in his
  window on its chart.
- **Lab**: trades alone from $10,000 on the real daily history of forty US stocks, never at the broker, revises its
  strategy, then replays a year out of sample. The forty are today's large caps, a survivors' sample: a strategy
  proved there earns a paper trial, not trust.
- **Never sends an order**: by voice Hermes prepares one in the ticket; it leaves only when you confirm it.

**Also**: a news tab of the headlines that move markets, a discreet mode for screen sharing, price alerts (on a touch or on a bar's close, the daily one at the regular session's close), account alerts (margin, day loss, earnings) on screen with a sound, and by Discord or email if you want them, an
optional morning mantra, English or French.

## Limits

Flight Desk sees the market through your IBKR account, and inherits its limits.

- **IBKR is the only price source.** Quotes and bars come from your market data subscriptions; without one, quotes are
  15 minutes late (the desk shows it).
- **About 100 live quotes at once.** That is what IBKR serves most accounts. The desk keeps them for your positions,
  orders, alerts and what is on screen; the rest of a long watchlist is followed without a live price.
- **Human speed, not tick speed.** IBKR sends sampled quotes, a few a second, not every trade, and paces history
  requests. Built for planned trades, not scalping.
- **One session per login.** TWS or the mobile app on the same login takes the data away; a login dedicated to the API
  avoids it, but IBKR bills market data per login: that one needs its own subscriptions. The live gateway restarts
  each day without asking you anything; you log in again when IBKR ends the session itself: its weekly expiry, and
  some early-morning resets of its European servers.
- **Stocks and Bitcoin in eleven currencies.** The account may be in any base currency IBKR keeps; stocks priced in a
  currency outside the list above are charted, not traded. A rate the account's ledger lacks (a currency it never held)
  comes from IBKR's forex venue, its last daily midpoint, refreshed hourly. Board lots and tick sizes are IBKR's, per
  stock.
- **Hermes costs what Claude costs.** Every analysis, conversation and scheduled job is billed by Anthropic to your key:
  [what each one costs, and how to spend less](./docs/HERMES.md#what-it-costs).

## Data sources

Only IBKR is needed; each other source adds a feature, with a free key, and the desk runs without it. Enter the keys
during the setup or in **Settings › Data**: they apply at once and stay on your machine (`data/data-keys.json`,
readable by you only, never shown again). Keys still in `.env` from an older desk are taken into it at the next start.

| Source | What it adds | Key | Free plan |
|---|---|---|---|
| [Interactive Brokers](https://www.interactivebrokers.com) | prices, bars, orders, account | your IBKR login | quotes 15 minutes late without a market data subscription |
| [Alpaca](https://alpaca.markets) | the news tab (Benzinga headlines) | Settings › Data | news included, 200 requests a minute, one news stream per account |
| [Eulerpool](https://eulerpool.com/developers) | Hermes' fundamental analysis, fundamentals, earnings, dividends and splits on the chart, earnings alerts | Settings › Data | 1,000 requests a month, no card: a stock costs 9 and is kept a week |
| [Anthropic](https://console.anthropic.com) | Hermes, through your own key | in `hermes/.env` | paid per use |

The free plans were checked in December 2026; providers change them, see their pricing pages.

## How it works

Everything runs on your machine and listens on it only: in Docker on macOS, Windows or Linux, or the engine as a
service on a Linux machine.

![Architecture of Flight Desk](site/media/architecture.svg)

```
shared/   contract between engine and page (zod), risk maths, texts (French source, English in i18n-en.ts)
engine/   Fastify: routes, live stream (SSE), the trading module (the only writer at the broker),
          SQLite journal, simulated broker and IBKR connector, MCP server for Hermes, the lab
web/      React + Vite + Tailwind: chart, ticket, views
gateway/  the two IB Gateways (Docker, IBC)        hermes/  the Hermes instance, its prompts, the speech servers
```

More in [docs/HERMES.md](./docs/HERMES.md) (the assistant) and [docs/DESIGN.md](./docs/DESIGN.md) (design notes).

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
endorsed by or sponsored by Interactive Brokers or TradingView. Try it on the simulated broker and a paper account first.

## Licence

[GNU AGPL-3.0](./LICENSE).
Hermes' voice at the desk is Kyutai's [Pocket TTS](https://github.com/kyutai-labs/pocket-tts) with the voice `charles`,
speaker p254 of the [VCTK corpus](https://datashare.ed.ac.uk/handle/10283/3443) (CC BY 4.0); another voice of its
catalogue is one setting away ([docs/HERMES.md](./docs/HERMES.md#voice-at-the-desk)). You may use, modify and share it; if you run a modified version for others over a network,
you must share your changes under the same licence.
