# Operating Flight Desk

Installing the desk as a service, what `setup.sh` does for you step by step, the commands you use day to day, the data
sources, the configuration and the limits. Back to the [README](../README.md).

## As a service on Linux

Optional, for a machine that stays on: the engine as a user service, the gateways and Hermes in Docker. Docker alone
runs the desk on macOS, Windows or Linux ([README](../README.md#install), [below](#run-by-docker-compose)).

**You need** a Linux machine (a mini-PC is plenty) with [Node 24](https://nodejs.org) and
[Docker](https://docs.docker.com/engine/install/), an [Interactive Brokers](https://www.interactivebrokers.com) account,
and, for Hermes only, a [Claude API key](./HERMES.md#the-claude-key).

```bash
git clone https://github.com/hivian/flight-desk.git && cd flight-desk
./setup.sh
```

`setup.sh` checks the prerequisites, installs the dependencies, writes `.env`, starts the two IB Gateways (demo and
live; the logins are asked once and kept in `gateway/secrets`), optionally starts Hermes and the voice
at the desk and connects them, builds the page and installs the engine as a user service. Run it again after a pull: it
skips what is already done.

Then open http://127.0.0.1:8650: the page creates the desk's account and walks you through the broker (the Simulation
asks for Alpaca's keys), your risk limits and the data keys. The first to open a desk without its account creates it: do
so before exposing the desk beyond this machine.
The account menu, top right, switches between Simulation (play money on real US
prices delayed 15 minutes, with Alpaca's free keys: [below](#the-simulation)), Demo and Live (log in to IBKR in the
gateway window and approve on IBKR Mobile). A red line runs along the top of the screen while you are on the live account. Day to day,
`./desk` does the rest ([below](#day-to-day)).

## Manual installation

1. **Node 24** through nvm, set as the default version. The service uses it as is.
   ```bash
   nvm install 24 && nvm alias default 24
   ```
2. **Dependencies and configuration**
   ```bash
   npm install
   cp .env.template .env      # then set the VNC password path and the optional keys
   ```
3. **Desk account**. Until it exists the desk answers nothing but its setup. Create it in the browser at the first opening (a first name and a password, then the broker, the limits and the optional keys): the first to open a desk without its account creates it, so do it before exposing the desk beyond this machine (a tunnel, a reverse proxy). Or set the password at the terminal, with no trace in the shell history (the page then skips the setup):
   ```bash
   read -rs p && printf '%s' "$p" | npm run -s set-password; unset p
   ```
4. **IB Gateway**, in the `gateway/` folder. Copy `gateway/.env.template` to `gateway/.env` and set `TWS_USERID` (the login of the demo account, which IBKR calls your paper trading account). Write the demo password in `gateway/secrets/tws_password` and the live window password in `gateway/secrets/vnc_password`. Then run `npm run gateway`. In the desk `.env`, point `IBKR_VNC_PASSWORD_FILE` to `gateway/secrets/vnc_password`. See the IB Gateway section below.
5. **Service**. The engine runs as a systemd user service. It starts with the machine, restarts 10 seconds after a crash and waits for IB Gateway to answer.
   ```bash
   npm run build
   cp deploy/flight-desk.service ~/.config/systemd/user/
   systemctl --user daemon-reload && systemctl --user enable --now flight-desk
   loginctl enable-linger "$USER"     # so the service starts without an open session
   ```

Without IB Gateway or an IBKR account, pick the Simulation at the setup and give it Alpaca's free keys
(or in Settings › Data). At the start the engine tries the account last chosen, then Demo, then the Simulation; when
none opens (no gateway answering, no Alpaca keys), it still serves the page, which says why and offers the three
accounts: it never stops nor restarts in a loop.

## Opening the desk

The engine listens on the machine only, at http://127.0.0.1:8650, and serves the built page. To reach it from another computer, put it behind something you trust, such as a VPN, a tunnel or an identity-aware proxy. The desk refuses any request whose host is not the machine.

### From your phone

On a phone the desk is laid out as an app. It opens on **Now**: the day's P&L, what is left before your daily loss limit, what asks for a look (a position without a stop, a level about to be reached), the positions and the orders waiting. The lists, the chart, Hermes and the **Logbook** are one tap away at the foot of the screen. Hermes has a page of his own, about the stock on the chart: the conversation, a line to write to him, a button to talk to him. On the chart, the candles keep half of the screen and the indicators under them share the rest; a double tap on the candles, or on one of those indicators, gives it the whole screen, and another brings the rest back. The logbook holds the trades (one to a line, its result and its R; a tap opens the rest), the performance and Hermes' notes. The rules, the lab and the settings are behind **More**, at the top. Menus and windows come up from the foot of the screen; a pull on the bar at their top closes them.

The chart is worked with the fingers: one drags it, two zoom, and one laid on it reads the candle (open, high, low, close) and offers an alert at that price. **Buy** and **Sell** open the ticket under the chart, an entry with its stop and its target sized by your risk, an order against your position alone. One button beside each indicator's name opens its window, where it is set, hidden, folded, moved or taken off. The button beside the units gives the candles the whole screen, without the indicators, and a double tap gives it to the candles or to the indicator under the finger; the drawing tools and **Reset view** are behind **Tools**. The plan's lines move on the candles as you change its prices. An order leaves by a slide all the way across, never by a tap, and nothing leaves while the engine is out of reach.

To reach it away from the machine without opening it to the internet, [Tailscale](https://tailscale.com) is the shortest way (free for personal use; WireGuard, nothing exposed):

1. Create the desk account first (above): the first to open a desk without one creates it.
2. Install Tailscale on the machine and on the phone, logged in to the same tailnet.
3. On the machine, publish the desk to your tailnet only, over HTTPS: `tailscale serve --bg 8650`. It prints the address, `https://<machine>.<tailnet>.ts.net`.
4. Add that host name to `DESK_ALLOWED_HOSTS` in `.env` (the desk refuses any other host), then restart the desk.
5. Open the address on the phone and log in with the desk password. Only your devices on the tailnet reach it, encrypted end to end.
6. Put it on the home screen, where it opens full screen, without the browser's bars: on an iPhone, Safari's **Share** menu, then **Add to Home Screen**; on Android, Chrome's menu, then **Install app**. The installed app keeps its own session: it asks for the password once.
7. Turn its notifications on: **More › Settings › Notifications**, **On this device**. A first one comes at once. From then on the phone is told of the orders filled, the alerts, the price alerts reached, Hermes' notes and his answers, even with the desk closed, and a tap opens the desk on what it is about. On an iPhone this works only from the home screen's icon, added from Safari (Brave has no such option there). Elsewhere, Brave leaves notifications off at first: turn on **Use Google services for push messaging** in its privacy settings, then restart it.

The notifications travel through the service of the browser's maker (Apple, Google, Mozilla or Microsoft), encrypted by the desk for that device alone: the service sees that a message went by, not what it says. The machine needs to reach it, and nothing has to reach the machine. The devices signed up are listed in the same place, where a lost one is removed; logging out removes the one in hand. They are kept with the desk's signing keys in `data/devices.json`, readable by you alone. A computer's browser can sign up the same way.

Never `tailscale funnel`: it opens the desk to the whole internet.

For interface work, the development server reloads the page on every change without `npm run build`. Run `npm run web` (port 5180, API calls are passed to the engine) and open http://localhost:5180.

Log in with the desk password, then pick an account in the top-right menu. Demo, Live (see below) or Simulation.

## Day to day

`./desk` at the root of the project wraps the usual commands. Run it alone for the list.

| Task | `./desk` | Underneath |
|---|---|---|
| Engine, page, gateways and Hermes at a glance | `./desk status` | `systemctl --user is-active flight-desk`, `curl http://127.0.0.1:8650/`, `docker ps` |
| Start, stop, restart the engine | `./desk start`, `stop`, `restart` | `systemctl --user start flight-desk`, `stop`, `restart` |
| Follow the log | `./desk logs` | `journalctl --user -u flight-desk -f -o cat` |
| Read a period of the log | `./desk logs "1 hour ago"` | `journalctl --user -u flight-desk --since "1 hour ago" -o cat` |
| Warnings and errors only | `./desk errors` | the log without the `"level":30` lines |
| Update | `./desk update` | `git pull && npm install && npm run build && systemctl --user restart flight-desk` |
| Development engine (reload on change) | `./desk dev` | stops the service, runs `npm run engine`, restarts the service when you leave |
| Development interface on port 5180 | `./desk web` | `npm run web` |
| Tests | `./desk test` | `npm test` |
| Back up the data | `./desk backup [folder]` | stops the service, copies `data/` to `backups/data-<date>`, restarts |
| IB Gateways | `./desk gateway start`, `stop`, `restart`, `logs`, `status` | `docker compose -f gateway/docker-compose.yml …` |
| Hermes | `./desk hermes setup`, `start`, `stop`, `restart`, `logs`, `status` | `hermes/setup.sh`, `docker compose -f hermes/docker-compose.yml …` |

The service and the development engine use the same port, so run only one of them at a time. All data lives in `data/`. That is the SQLite journal of each account, the watchlists, the password, the sessions and the Eulerpool caches. The demo gateway shows `healthy` in `./desk status` when it is connected to IBKR.

## Notifications

The desk shows everything on screen and keeps it in the journal. What should also reach you elsewhere is ticked in **Settings › Notifications**, kind by kind: on your phone, by mail once an SMTP account is set there, and in a channel of yours through a webhook. A price alert is sent once, when the price reaches it, or, for an alert on a bar's close, when a bar of its unit (5 min to 1 day, the regular session's) closes beyond it.

The webhook is an address your chat gives a channel. In Discord: the channel's settings, **Integrations › Webhooks › New webhook**, then **Copy webhook URL** ([Discord's guide](https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks)). Slack, Mattermost and Google Chat make one too. Paste it in the desk, which keeps it once a first message has reached the channel, in `data/webhook.json`, readable by its owner alone. Whoever holds the address can write in the channel: the desk never shows it again.

The desk writes there itself, Hermes stopped or not: your alerts, his analyses in brief, his daily signal, his weekly review and Sunday's summary. A message stops at 2,000 characters, Discord's limit; the rest is on the desk. A note or an analysis the channel does not take is not sent again; an alert is, a few minutes later.

## Going live

1. The desk account (step 3 above). Without it the desk will not open the login window.
2. Optionally set a cap per order in `.env` with `DESK_MAX_ORDER_VALUE=<largest order, in the account currency>`.
3. Pick the live account, at the setup or later in the account menu (top right). If the gateway is not connected, the IB Gateway window opens, with your IBKR username and password asked under it, then your security code. If IBKR Mobile asks you to approve the login instead, approve it there. A red line then marks the top of the screen.
4. If the gateway is stuck after the daily IBKR reset (06:25 to 07:45 CET), use "Reconnect the live account" in the same menu. It is shown while the account is disconnected and it closes and reopens the window.
5. When the live account stays cut off from IBKR for five minutes, the desk opens the demo account in its place, and an amber line says so on every view. Your real positions and orders stay at IBKR. The desk never goes back by itself: once the line says the live account is back, click **Back to live**, or **Stay on demo** to keep the demo account and log the live gateway out. During the daily IBKR reset, the five minutes start at its end.
6. Without a demo account to open, or once that one is cut off for five minutes too, the desk opens the Simulation: US stocks only, prices 15 minutes late. It needs your Alpaca keys; without them the desk stays where it is, says why, and tries again every five minutes. When IBKR answers again, click **Back to live** or **Open the demo account**, or **Stay on the simulation** to keep it and log the live gateway out.

## IB Gateway

The engine talks to IB Gateway through the TWS API. Two gateways run in Docker, from the `ghcr.io/gnzsnz/ib-gateway` image driven by IBC, defined in `gateway/docker-compose.yml` (`npm run gateway`). Both listen on the machine only.

- `ib-gateway` is the demo account, on `127.0.0.1:4002`, with automatic login.
- `ib-gateway-live` is the live account, on `127.0.0.1:4001`, with no stored credentials. You log in by hand from the account menu. The IB Gateway window appears in the desk, you type your IBKR credentials, then your security code, or approve the login on IBKR Mobile. After a restart of this gateway you log in again.

Switching the desk from the live account to demo yourself also logs the live gateway out; the desk's own switch after a cut leaves it logged in. IBKR serves market data to one session per login, and demo would get nothing otherwise. The live gateway is logged out by restarting its container, never by IBC's STOP: cut from IBKR's servers, as every morning during their maintenance, a gateway told to stop hangs on "Shutdown progress".

Both gateways restart daily, demo at 08:00 and live at 09:00 on their clock (`TZ`), after the IBKR European server reset (06:25 to 07:45 CET). The restart needs a live connection to IBKR. If it starts while the live gateway is still re-authenticating, it hangs on "Shutdown API". A gateway closed while it has lost IBKR's servers, as when you pick the live account again after a cut, hangs the same way. The engine reads the container log every minute, restarts the container after five minutes stuck, and sends "Live gateway restarted" through the alerts route. You then log in again from the account menu. If you pick the live account while the gateway is already at its login window, the desk opens the window without restarting the gateway. The window reconnects on its own if the gateway restarts while it is open.

## Limits

Flight Desk sees the market through your IBKR account, and inherits its limits.

- **IBKR is the only price source.** Quotes and bars come from your market data subscriptions; without one, IBKR gives
  15-minute delayed quotes, and the desk shows a badge when this is the case.
- **About 100 live quotes at once.** That is what IBKR serves most accounts. The desk keeps them for your positions,
  orders, alerts and what is on screen; the rest of a long watchlist is followed without a live price.
- **Human speed, not tick speed.** IBKR sends sampled quotes, a few a second, not every trade, and paces history
  requests. Built for planned trades, not scalping.
- **One session per login.** TWS, the portal or the mobile app on the same login takes the data away and kicks the
  gateway out; a login dedicated to the API avoids it, but IBKR bills market data per login: that one needs its own
  subscriptions. The live gateway restarts each day without asking you anything; you log in again when IBKR ends the
  session itself: its weekly expiry, and some early-morning resets of its European servers.
- **Stocks and Bitcoin in eleven currencies.** Stocks and ETFs priced in euros, dollars, pounds (London's pence
  included), Swiss francs, Canadian and Australian dollars, Swedish, Danish and Norwegian kroner, yen or Hong Kong
  dollars (US exchanges, Euronext, Xetra, London, Zurich, Toronto, Stockholm, Copenhagen, Oslo, Sydney, Tokyo, Hong
  Kong), and Bitcoin. Metals, futures, indices and stocks priced in other currencies (Singapore, Johannesburg…) are
  charted, not traded; no options, futures or forex orders. The account may be in any base currency IBKR keeps. A rate
  the account's ledger lacks (a currency it never held) comes from IBKR's forex venue, its last daily midpoint,
  refreshed hourly. Board lots and tick sizes are IBKR's, per stock.
- **Hermes costs what Claude costs.** Every analysis, conversation and scheduled job is billed by Anthropic to your key:
  [what each one costs, and how to spend less](./HERMES.md#what-it-costs).
- **The day runs on the desk's clock.** The day's P&L (top bar, day loss, day lock) runs from midnight in the desk's zone, not on IBKR's clock: the account's value against its value at the day's first reading (when the engine starts during the day, the value less IBKR's own daily P&L), kept in the journal. IBKR's live P&L moves it between two account summaries, which come every 3 minutes at most and only when the value changed; each one sets it back to the value. When IBKR restarts an instrument's day (near 6 a.m. in Paris for a US stock), its daily P&L jumps while the positions' unrealized P&L stays exactly the same: the desk takes that for the restart and its figure does not move. A restart that comes while a position trading at all hours (Bitcoin) moves the unrealized P&L shows until the next summary, about 3 minutes at most; a real change taken for a restart (a commission) is set right by that summary too. A deposit or a withdrawal during the day counts as a gain or a loss.

## Run by Docker Compose

`docker compose up -d` at the root runs the whole desk in containers, on any machine with Docker: `desk`, `ib-gateway`, `ib-gateway-live`, `hermes-setup` (a one-shot run of `hermes/setup.sh` in Hermes' image), `hermes`, `docker-proxy`, and `stt` and `tts` with `COMPOSE_PROFILES=voice`. The first start builds the desk from the clone, a few minutes. The page takes the demo account's IBKR login and the Claude key (Settings › IBKR account and Settings › Hermes); the desk writes them, with the secrets it makes for the others (the gateway window's password, Hermes' MCP token, API key and route secrets), in the `secrets` volume, mode 600, and never shows them again. Each gateway waits there for what it needs. A new IBKR login restarts the demo gateway; one IBKR did not take is kept, to be tried again, changed or removed in Settings › IBKR account. New Hermes keys run `hermes-setup` again, then restart Hermes.

The desk reaches the Docker API through `docker-proxy`, an HAProxy on a network of its own with the desk alone ([deploy/docker-api-proxy.cfg](../deploy/docker-api-proxy.cfg)): the log, state and restart of the gateways and Hermes, everything else refused. The gateways are on another one (`brokers`) with the desk, out of Hermes' reach. An optional `.env` beside the compose file sets `DESK_PORT`, `TZ`, the data keys and `COMPOSE_PROFILES`.

| What | Command |
| --- | --- |
| State | `docker compose ps` |
| Logs | `docker compose logs -f desk` (or `ib-gateway`, `hermes`, `hermes-setup`) |
| Update | `git pull && docker compose pull && docker compose up -d --build` |
| Back up the data | the `desk-data`, `secrets` and `hermes-data` volumes |
| Try a version first | `scripts/preprod.sh new v0.6.2`, or a branch, or a pull request's number |

`scripts/preprod.sh` runs a second desk beside yours on port 8750, with a folder, volumes and logins of its own. It never opens the live gateway. `new` erases that second desk's data, `update` keeps it, and `direct` puts a working folder's code there without a commit. Run it with no argument for the list.

## Account history (Flex)

Your positions, your trades of the day and the account's current value come from the gateway, live: they need none of this. The Flex report adds what the gateway does not give: the account's value at each close (its curve, the real return, the drawdown and the fiscal years of the Performance view), the deposits, interest and dividends, and the trades placed while the desk was off or before it existed.

Set it up once per account, live and demo, in IBKR's [Client Portal](https://www.ibkrguides.com/clientportal/performanceandstatements/activityflex.htm). The names below are the portal's in English.

1. Open **Performance & Reports › Flex Queries**, then the **+** beside **Activity Flex Query**. Name the query.
2. Under **Sections**, open each of these three, tick **Select All** (the desk ignores the fields it does not read), then **Save**:

   | Section | What the desk takes from it | Fields it reads |
   | --- | --- | --- |
   | Net Asset Value (NAV) Summary in Base (`EquitySummaryInBase` in the report) | the account's value each day | Report Date, Total |
   | Cash Transactions | deposits, withdrawals, interest, dividends, fees | Type, Amount, FX Rate to Base, Date/Time, Report Date |
   | Trades, level Execution | the trades placed without the desk | Symbol, Currency, FX Rate to Base, Asset Class, Buy/Sell, Quantity, Trade Price, Proceeds, IB Commission, IB Commission Currency, Date/Time, IB Order ID, IB Execution ID, Order Reference, Level of Detail |

3. Under **Delivery Configuration**: Format **XML**, Period **Last 365 Calendar Days**.
4. Under **General Configuration**: Date Format **yyyyMMdd**, Time Format **HHmmss**, Date/Time Separator **; (semi-colon)**, Breakout by Day **No**. Then **Continue** and **Create**.
5. Note the **query id**: it is beside the query's name, under the information icon.
6. On the same page, open **Flex Web Service Configuration**, turn the service on and generate a token. Pick the longest duration, one year (IBKR proposes six hours), and leave the IP address empty.
7. In the desk, open **Settings › IBKR account**, enter the query id and the token, then click **Save and fetch**. **Fetch the earlier years** goes back to the opening of the account, one report per year.

The desk then asks for the report by itself once a day, from 8 in the morning, and again every hour while the last weekday's close is missing from it or after a passing failure. The token is all there is to renew, once a year: a new one cancels the old one.

| The desk says | What to do |
| --- | --- |
| Your Flex token has expired | generate a new token (step 6) and paste it. The desk asks IBKR nothing more until then |
| IBKR does not recognise this Flex token, or does not know this Flex query | paste the token again, or check the query id |
| IBKR blocks the requests after too many failures | wait: the desk tries again an hour later. A new token is tried at once |
| This Flex report is another IBKR account's | create the query from the account on screen, live or demo |

The other refusals carry IBKR's own words, listed in its [error codes](https://www.ibkrguides.com/clientportal/performanceandstatements/flex3error.htm).

## Data sources

IBKR or Alpaca is needed (Alpaca for the Simulation); each other source adds a feature, with a free key, and the desk
runs without it. Enter the keys
during the setup or in **Settings › Data**: they apply at once and stay on your machine (`data/data-keys.json`,
readable by you only, never shown again). Keys still in `.env` from an older desk are taken into it at the next start.

| Source | What it adds | Key | Free plan |
|---|---|---|---|
| [Interactive Brokers](https://www.interactivebrokers.com) | prices, bars, orders, account | your IBKR login | quotes 15 minutes late without a market data subscription |
| [Alpaca](https://alpaca.markets) | the Simulation account ([below](#the-simulation)); the news tab (Benzinga headlines); the lab's daily bars without the gateway ([below](#alpaca-market-data)) | Settings › Data | US stocks only, prices 15 minutes late, 200 requests a minute, 30 symbols on one quote stream, one news stream |
| [Eulerpool](https://eulerpool.com/developers) | Hermes' fundamental analysis, fundamentals, earnings, dividends and splits on the chart, earnings alerts | Settings › Data | 1,000 requests a month, no card: a stock costs 9 and is kept a week |
| [Anthropic](https://platform.claude.com/keys/api-keys) | Hermes, through [your own Claude key](./HERMES.md#the-claude-key) | in `hermes/.env`, or Settings › Hermes under Docker Compose | paid per use; monthly credits with a Max, Ultra or Team plan |

The free plans were checked in December 2026; providers change them, see their pricing pages.

### Alpaca market data

With Alpaca's keys, the desk reads market data from Alpaca as well as IBKR, read only: it never calls Alpaca's trading
API. Measured on 20 Dec. 2026 with a free (Basic) key:

- **Delayed.** The free plan serves the consolidated tape (SIP, every US venue) 15 minutes late. Both the history and
  the stream (`delayed_sip`) are, so they join on the same clock: a chart's live bar starts from the last bar of its
  history and takes the stream's minutes from there.
- **US stocks only.** No Euronext, no Xetra, no Hong Kong, no crypto, no index (SPY stands in for the S&P 500).
- **Limits.** 200 REST calls a minute; one connection to the quote stream per key (a second engine on the same keys is
  refused, code 406); 30 symbols on that stream (the 31st is refused, code 405). The desk subscribes the open chart
  first, then the positions, the working orders, the alerts and the lists shown; the symbols past 30 are read again
  every minute over REST and underlined dotted in the watchlist. The stream reconnects on its own, a little later
  each time (1 s up to 30 s), and subscribes the same symbols again.
- **History.** Daily bars from 2016-01-04 (UBER from its listing, 2019-05-10), adjusted here for splits only.

**The lab's bars** (the lab is off for now, `LAB_ENABLED` in `shared/lab.ts`). With the keys, *Harvest the history* reads the daily bars from Alpaca, without the gateway and on
any account; without them, from IBKR through the demo gateway, as before. Alpaca's bars are adjusted for splits only,
as IBKR's TRADES bars: the lab pays the dividends itself, so nothing is counted twice. Each stock records its source
and adjustment. Stocks already harvested are never rewritten: *Harvest again from Alpaca*, offered once the keys
are set, replaces IBKR's bars after a confirmation, and is refused while a run plays. The old bars are kept in
`lab_bar_replaced`. A stock's new bars and its source are written in one transaction, never one without the other, and
one harvest runs at a time whichever account started it. A stock Alpaca refuses keeps its IBKR bars whole, usable by the
runs on them, listed among the refused, and is asked again at the next *Harvest again*.

**One source per run.** A run pins its bar source when it is created (`lab_run.bar_source`) and reads only that
source's bars for its whole life: its turns, its fills, its trade charts, its NAV and Hermes' `lab_*` tools read the
archived bars once the stocks were harvested again. A run is never created while a harvest moves the stocks (two
sources at once); after one that some stocks failed, it takes the source most stocks are on, the others out of it. A
run whose bars are gone does not resume on others: it says why. The Lab view and `lab_get_run` give the
run's `barSource`. Runs made after a re-harvest play on Alpaca's bars.

**Alpaca against IBKR**, the 40 stocks, 2019 to 2026, measured on 21 Dec. 2026:

- *Closes.* Alpaca's own daily close is the day's last trade, and a late print takes it now and then: on CVX on
  2020-03-16 the NYSE's closing auction crossed at 69.70 at 16:04, IBKR says 69.70, Alpaca's bar 75.64, an 18,000-share
  print on Nasdaq at 16:07 (also DIS 2020-03-18, 88.80 against 82.33; GS 2020-03-12, 150.68 against 159.59; TSLA
  2020-12-18, its S&P 500 entry, 231.67 against 219.45, a 3,931-share print after the 69-million-share cross). IBKR is
  right on those days. The harvest takes each day's close from Alpaca's closing auction (`/v2/stocks/auctions`, the
  largest closing print, scaled by the day's split factor): over 78,822 days, 12 still differ by more than 0.1 %, none
  by more than 1 % (the worst, UBER on 2019-08-12, 0.74 %); before, 20 differed by more than 1 %, up to 8.5 %. Alpaca's
  daily high and low cover the regular session only; its volume counts the hours before and after it too.
- *Spin-offs.* Alpaca adjusts for splits but not for spin-offs, whatever its `adjustment` parameter says (`spin-off`
  and `split,spin-off` give the same closes as `split`; `all` adds the dividends). Merck before Organon's spin-off on
  2021-06-03 (one OGN for ten MRK) was 4.88 % above IBKR's adjusted bars, and the ex-day read -2.6 % where it was
  +2.2 %. The harvest leaves MRK's days before 2021-06-03 out rather than wrong: from Alpaca, MRK starts there.
- *Volume.* Alpaca's daily volume is 1.24 to 2.53 times IBKR's by stock (median 1.8). Alpaca's is the whole
  consolidated tape: odd lots, off-exchange prints reported to the FINRA TRF (a quarter to a half of the regular session on
  PEP, KO and DIS), the closing cross, and the extended hours. IBKR's historical volume is filtered: IBKR says its
  history leaves out trades away from the NBBO (combos, blocks, derivatives) and counts its "last" ticks only. Its
  units are shares, not lots (the ratio would be 100). On one day of PEP, DIS and KO no simple slice of the tape
  (regular hours, round lots, lit venues) gives IBKR's figure, so the floor is calibrated, not rebuilt: the liquidity
  floor is 50 M$ a day on IBKR's bars and 90 M$ (1.8 times) on Alpaca's. All 40 stocks pass it every day of 2020 to
  2026 either way.

**Companies' events.** The lab's dividends and its earnings blackout come from Eulerpool by ISIN, and IBKR gives none
for a US stock: until 21 Dec. 2026 no stock had one, so no run ever had a dividend or a blackout. The universe now
carries each stock's ISIN (`shared/lab-universe.ts`, checked against OpenFIGI; XOM's is Exxon Mobil's, under which
Eulerpool keeps its history), and the engine fills the events of the stocks harvested without them at its start,
their bars untouched; Eulerpool knows no fund, so SPY and QQQ have none. The lab reads every event since the start, not
the desk's last two years, and drops a dividend Eulerpool lists twice within 20 days (5 of 923 since 2019). A run
pins this too: each event records when it entered the lab (`lab_company_event.known_at`, kept when it is read again),
and a run reads only those known at its creation, never one harvested while it plays. The runs made before any
(`lab_run.company_events` false) play on without them, and the Lab view says "No dividends and no earnings
blackout" on them.

### The Simulation

*Simulation* in the account menu ("US stocks, Alpaca, 15 min delayed") trades play money on Alpaca's prices: it
fills your orders on them, with IBKR's fixed pricing as commission, from $50,000 in dollars, in a cash account. It needs
Alpaca's free keys: without them its entry stays in the menu, says so, and opens Settings › Data; the keys are tried
read-only on Alpaca's market data when saved, and refused keys are never kept. It has its own journal
(`desk-sim-alpaca.db` beside `DESK_SIM_DB_PATH`), and works on the same watchlists as Demo and Live. The top bar says
"Delayed 15 min". A stock Alpaca
does not price (a Paris or Hong Kong one in your lists) stays listed, marked "Unavailable", and takes no order: a
simulated price beside real ones would be fiction. Prices and fills come from the last sales only, as the consolidated
tape counts them: a trade whose sale conditions keep it out of the last sale (odd lot, average price, derivatively
priced, contingent, prior reference, sold out of sequence…) moves neither the price, the fills nor the live bar, the
list Alpaca applies to its own bars ([Stock Minute Bars](https://alpaca.markets/learn/stock-minute-bars), after the CTS
and UTP specifications). An order trades only on a price of its session, as a broker would: a market order or a stop
sent outside the regular hours waits for the next session and fills on its first trade (a market order sent on a
Sunday fills at Monday's open, 15 minutes late like the rest); a limit allowing the extended hours trades before and
after them too, on the Form T trades. The session follows [NYSE's calendar](https://www.nyse.com/markets/hours-calendars)
through 2028: closed on its holidays, closing at 13:00 on its early closes (24 Dec. 2026). A stop limit gone through
on a gap becomes its limit and waits there. The working orders are kept in the journal (`desk_setting`
`sim-alpaca-book`) and come back after a restart or an account switch, with the positions; a stock held or with an
order is followed for its price even off the lists. If Alpaca stops answering, the prices stop and the account menu
says the stream is cut; nothing simulated fills the gap. Down or refusing the keys as the account opens, the account
opens all the same, its stocks "Unavailable" and asked again each minute until Alpaca answers. Search finds any US ticker typed whole, in any case, a share class too
(BRK.B), and the stocks of your lists by name; Alpaca's market data has no search by name for the others. The scanner
offers the day's movers and most active US stocks (no 52-week scans).

The former Simulation on simulated prices is gone. Its journal, `data/desk-sim.db`, stays on disk untouched and is no
longer opened by the desk.

## Commands

| Command | Role |
|---|---|
| `npm run engine` | engine with automatic reload |
| `npm run web` | development interface (Vite, port 5180, reloaded on every change) |
| `npm test` | unit and integration tests together |
| `npm run test:unit` | unit tests (`*.test.ts`). Pure logic, no database, disk, network or broker. Engine side: risk, schemas, indicators, Fibonacci, Flex parsing, dates, alerts, order outcome messages. Interface side: formats, preferences, API client and its stream, chart overlays and custom indicators (KLineChart is replaced by a recorder that keeps each model and calls it with chosen coordinates). Hooks and views (`*.test.tsx`) are rendered in jsdom with the engine replaced: order submission and retry, plan, single order, cancellation, preferences, watchlists, engine data, login, earnings menu, Trades |
| `npm run test:integration` | integration tests (`*.int.test.ts`). The engine started as the service starts it (`main.ts`, including account switch), SQLite in memory, disk, sockets, server through `inject`, the tests' broker and a fake Alpaca market, MCP server on a real port, the full life cycle of a trade, each route and its refusals, the IBKR gateway against a fake IB API (connection, account, quotes, search, brackets, refusals, changes, close, fills), the password script as run at the terminal |
| `npm run test:coverage` | coverage of the two suites above (the e2e suite is not counted) |
| `npm run test:e2e` | builds the interface, then runs Chromium against the engine on the Simulation (the fake Alpaca, US stocks) and, for what only an IBKR account has (positions and orders placed elsewhere, ISIN search, indices and futures, Eulerpool's reports), on the IBKR double; never the live account. Covers the first opening (account, Alpaca's keys, broker, limits, data keys, the closed window), the order path (plan, decision, submission, lost answer, reload, double-click) and the interface (plan without resizing, panes, settings by double-click, log scale and its button, light theme, templates, sections, right column, news, symbol kept on reload, open trades, fill notice, earnings menu, fundamentals, Hermes and Flex settings, limits changed during observation, price alerts). |
| `npm run test:paper` | real orders on the IBKR demo account, far from the price and cancelled at the end. Bracket, resends, simultaneous submissions, refusals, restart |
| `npm run test:paper-trades` | real trades of one share on the demo account, during the US session (skipped otherwise; `PAPER_TRADES_MARKET=paris` or `xetra` for a European session). Market buy closed at the target, short sale closed at the stop, a target on part of a position paired with the stop on all of it. Values are checked against IBKR fills, orders are cancelled and shares returned at the end. Their decisions are written in the demo journal at submission as desk trades, judged by Hermes like the others and marked "test" |
| `npm run test:all` | everything above: types, tests, e2e, then the two demo suites |
| `npm run typecheck` | type check of shared, engine and interface |
| `npm run build` / `npm start` | build the interface / run the engine that serves it |

## Configuration

Every variable is optional and validated at startup (`engine/src/config.ts`). The engine also reads a `.env` file at the root if there is one (ignored by git). Hermes settings live in the Settings view, not here.

The morning mantra is optional and off by default: write your own lines in the Settings view (Settings › The desk ›
Morning mantra), or start from the example offered there. They are shown the first time the desk is opened each day,
before the chart. Emptied, nothing is shown. The text is
kept by the engine like the other preferences (`/api/prefs/mantra`), in `data/`, never in the code.

| Variable | Default | Role |
|---|---|---|
| `IBKR_HOST` / `IBKR_PORT` / `IBKR_CLIENT_ID` | `127.0.0.1` / `4002` / `1` | connection to IB Gateway |
| `ENGINE_HOST` / `ENGINE_PORT` | `127.0.0.1` / `8650` | engine address |
| `IBKR_LIVE_PORT` | `4001` | live account IB Gateway |
| `IBKR_COMMAND_PORT` | `7462` | IBC command server of the demo gateway (logout). The live gateway is logged out by restarting its container |
| `IBKR_LIVE_CONTAINER` | `ib-gateway-live` | live gateway container, restarted by the engine when it stays stuck on its way out (daily restart, or closed while cut from IBKR) |
| `IBKR_VNC_PORT` / `IBKR_VNC_PASSWORD_FILE` | `5900` / unset | live IB Gateway window relayed in the desk, and its password file |
| `DESK_MAX_ORDER_VALUE` | unset | cap per order, in the account currency |
| `TZ` | the machine's zone (`Europe/Paris` in Docker Compose) | the desk's time zone, an IANA name such as `America/New_York`; an invalid one is ignored. Its days (calendar, the day's limits, alerts, the lab) and the hours in its stats and in what Hermes reads. The page shows moments on the browser's clock and counts days in this zone. Give the gateways the same (`TZ` of `gateway/.env`, which `setup.sh` writes; the root compose shares it): the engine reads their log in it |
| `DESK_DB_PATH` | `data/desk-demo.db` | SQLite journal of the demo account (an old `data/desk.db` is renamed at startup) |
| `DESK_SIM_DB_PATH` | `data/desk-sim.db` | where the Simulation's journal goes: beside it, `-alpaca` added to the name (`data/desk-sim-alpaca.db`). The file itself, the former simulated-prices journal, is no longer opened |
| `DESK_LAB_DB_PATH` | `data/desk-lab.db` | the lab: the harvested daily bars and the runs where Hermes trades alone |
| `DESK_LIVE_DB_PATH` / `DESK_LISTS_PATH` / `DESK_AUTH_PATH` | `data/desk-live.db` / `data/desk-lists.db` / `data/desk-auth.json` | live account journal, watchlists shared by the accounts, desk password |
| `DESK_WEB_ROOT` | `dist/web` | interface served in production |
| `DESK_ALLOWED_HOSTS` | the machine addresses | extra host names accepted |
| `ALPACA_API_KEY_ID` / `ALPACA_API_SECRET_KEY` / `EULERPOOL_API_KEY` | unset | former location of the data keys, now entered in Settings › Data (kept in `data/data-keys.json`). Imported there at the start when it has none for that source, then safe to remove. Eulerpool: at most nine requests per stock per week, monthly cap of 20,000 set by the desk |
