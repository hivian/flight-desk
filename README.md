<p align="center"><img src="web/public/logo.svg" width="88" alt="Flight Desk logo"></p>
<h1 align="center">Flight Desk</h1>
<p align="center"><strong>The trading desk that talks back.</strong><br>
Say what you are about to do: Hermes, an AI coach who sees the same chart, tells you when it sounds like fear.<br>
Then the desk sizes the trade from your risk and keeps a record of what you decided.<br>Open source, for Interactive Brokers.</p>

<p align="center">
  <a href="https://github.com/hivian/flight-desk/actions/workflows/ci.yml"><img src="https://github.com/hivian/flight-desk/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/hivian/flight-desk/releases"><img src="https://img.shields.io/github/v/release/hivian/flight-desk?sort=semver" alt="Latest release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/licence-AGPL--3.0-blue" alt="Licence AGPL-3.0"></a>
  <a href="https://github.com/hivian/flight-desk/pkgs/container/flight-desk"><img src="https://img.shields.io/badge/docker-ghcr.io-2496ED?logo=docker&logoColor=white" alt="Docker image"></a>
  <a href="https://ko-fi.com/nosco"><img src="https://img.shields.io/badge/tip-Ko--fi-FF5E5B?logo=kofi&logoColor=white" alt="Leave a tip on Ko-fi"></a>
</p>

<p align="center">
  <sub>Works with <a href="https://www.interactivebrokers.com">Interactive Brokers</a> · <a href="https://github.com/NousResearch/hermes-agent">Hermes Agent</a> · <a href="https://www.anthropic.com/claude">Claude</a></sub><br>
  <a href="https://hivian.github.io/flight-desk/">Website</a> · <a href="#try-it-in-two-minutes">Try it</a> · <a href="#install">Install</a> ·
  <a href="#limits">Limits</a> · <a href="./docs/OPERATIONS.md">Docs</a> · <a href="https://github.com/hivian/flight-desk/discussions">Discussions</a>
</p>

<p align="center">
  <a href="https://hivian.github.io/flight-desk/#demo"><img src="docs/media/demo.gif" width="860" alt="Talking to the desk: the trader says he is afraid to miss a bounce on NVDA; Hermes names the fear of missing out and asks for a break above a level first; asked for his full analysis, he launches it, and its levels land on the chart and its reading in his window"></a><br>
  <sub><a href="https://hivian.github.io/flight-desk/#demo">▶ Watch the trailer (2 min 18)</a> · a demo account, the voice scene replayed</sub>
</p>

Flight Desk is an open-source trading desk for Interactive Brokers, made to work on a trader's discipline. Most
platforms make it easy to click *Buy*; here you talk the trade through first with Hermes, who names the bias you may
not see and pushes back when you are about to rush. Then **plan the flight, fly the plan**: the trade is drawn on
the chart, its size follows your risk, and you see what is at stake before anything reaches IBKR. It runs on your own
machine, macOS, Windows or Linux, against your own account: no cloud, no telemetry.

## What it does

- **[Talk to your desk](https://hivian.github.io/flight-desk/#voice)**: press Cmd+E (Ctrl+E on Linux and Windows), talk, press it again to send; Hermes sees your chart, knows your record, names the bias you may not see and works the desk. Ask him to keep an answer, and it becomes a note in your journal.
- **[A coach and an observation month](https://hivian.github.io/flight-desk/#coaching)**: a verdict on each trade, a month of limits measured without blocking, then a report.
- **[The plan is the order](https://hivian.github.io/flight-desk/#plan)**: entry, stop and target on the chart, the size from the risk you set on a bar, the stake and every limit shown before you send.
- **[Your record, as IBKR keeps it](https://hivian.github.io/flight-desk/#journal)**: an insert-only journal, trades with net P&L and R, performance by fiscal year and by setup.
- **[An analyst on your chart](https://hivian.github.io/flight-desk/#analyst)**: standard, Elliott wave or fundamental readings, levels and scenarios drawn, every call scored afterwards, right or wrong.
- **[The desk on your phone](https://hivian.github.io/flight-desk/#phone)**: installed like an app over your private network, laid out for one thumb, with its notifications.

Every feature, the screens and how it all fits together are on the [website](https://hivian.github.io/flight-desk/).

## Try it in two minutes

No IBKR account needed: the **Simulation** trades play money on real US stock prices, delayed 15 minutes. **You need**
[Docker](https://docs.docker.com/get-docker/) and the API keys of a free [Alpaca](https://alpaca.markets) account: the
setup asks for them at its third step, and this trial goes no further without them. They stay on the engine, never in the browser.

Start Docker first: Docker Desktop, or on a Mac [Colima](https://github.com/abiosoft/colima) (`brew install colima docker`,
then `colima start`). If the command fails on `docker.sock` with `no such file or directory`, Docker is not running.

```bash
docker run -d --name flight-desk -p 127.0.0.1:8650:8650 -v flight-desk-data:/app/data ghcr.io/hivian/flight-desk
```

Wait about twenty seconds, then open **http://localhost:8650**. A short setup creates the desk's account (a first name and
a password), opens the Simulation with your Alpaca keys, then asks for your risk limits and the other data keys (optional).

**Hermes is not in this trial**: this command runs the desk alone. He comes with the full [install](#install) below and a
[Claude API key](./docs/HERMES.md#the-claude-key), on the Simulation too.

## Install

For your IBKR demo and live accounts and Hermes, on macOS, Windows or Linux. **You need** [Docker](https://docs.docker.com/get-docker/)
(Docker Desktop on macOS and Windows), an [Interactive Brokers](https://www.interactivebrokers.com) account (or, for the
Simulation alone, free Alpaca keys), and, for Hermes, a [Claude API key](./docs/HERMES.md#the-claude-key).

```bash
git clone https://github.com/hivian/flight-desk.git && cd flight-desk
docker compose up -d
```

The first start builds the desk, a few minutes. Open **http://localhost:8650** as soon as `docker compose ps` shows the
desk healthy: the command itself returns a few minutes later, once Hermes is set up. The page creates the desk's account,
then opens the one you pick: IBKR **demo** (its login; IBKR calls it your paper trading account), **live** (you log in to IBKR yourself, in IB Gateway's window)
or the Simulation (free Alpaca keys). Your logins and your Claude key stay on your machine. `COMPOSE_PROFILES=voice` in an `.env` beside the
compose file adds the voice at the desk (about 4 GB of memory more). To update: `git pull && docker compose pull &&
docker compose up -d --build`. To run the engine as a service on a Linux machine, the day-to-day commands and the data
sources: [docs/OPERATIONS.md](./docs/OPERATIONS.md#as-a-service-on-linux).

## Limits

Flight Desk sees the market through your IBKR account, and inherits its limits. The main ones are below; the full list,
from the 100 live quotes to the day's P&L, is in [docs/OPERATIONS.md](./docs/OPERATIONS.md#limits).

- **IBKR is the only price source**: your market data subscriptions; without one, quotes are 15 minutes late.
- **Stocks, ETFs and Bitcoin**, in eleven currencies; no options, futures or forex orders (metals, futures, indices: chart only).
- **One session per login**: TWS or the phone on the same login takes the data away; a login for the API alone avoids
  it, but IBKR bills market data per login, so that one needs its own subscriptions.
- **You log in to the live account** again whenever IBKR ends the session: its weekly expiry, some early-morning resets.
- **Hermes costs what Claude costs**, billed by Anthropic to your key: [what each job costs](./docs/HERMES.md#what-it-costs).

## Security

The desk listens on `127.0.0.1` only, behind its own password, and refuses requests from any other host. Your IBKR
logins and API keys stay on your machine, out of the repository. There is **no automatic trading**: an order leaves only
once you confirm it. Never expose the desk to the internet; to reach it from your phone, use
[Tailscale](./docs/OPERATIONS.md#from-your-phone). More, and how to report a vulnerability, in [SECURITY.md](./SECURITY.md).

## Contributing

Issues and pull requests are welcome: start with [CONTRIBUTING.md](./CONTRIBUTING.md). Questions and ideas go to
[Discussions](https://github.com/hivian/flight-desk/discussions).

## Support

Flight Desk is free, every feature included. If it helps you, you can [leave a tip on Ko-fi](https://ko-fi.com/nosco): it supports
the project's development.

## Disclaimer

Flight Desk is a tool, not advice: trading involves the risk of losing money, and you are responsible for every order
you send. The software is provided **as is, without warranty** (see the licence). Not affiliated with, endorsed by or
sponsored by Interactive Brokers or TradingView. Try it on the Simulation and a demo account first.

## Licence

[GNU AGPL-3.0](./LICENSE): you may use, modify and share it; if you run a modified version for others over a network,
you must share your changes under the same licence. Hermes' voice is Kyutai's [Pocket TTS](https://github.com/kyutai-labs/pocket-tts)
with the voice `charles`, speaker p254 of the [VCTK corpus](https://datashare.ed.ac.uk/handle/10283/3443) (CC BY 4.0).
The trailer's music is [100 Seconds](https://www.free-stock-music.com/punch-deck-100-seconds.html) by Punch Deck, edited
([CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)).
