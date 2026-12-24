# Hermes and the desk

How the AI assistant is run and connected to the desk. Back to the [README](../README.md).

## The Hermes instance

The repository includes its own Hermes instance in `hermes/`. It serves this project only. Everything it reads from the project is in `hermes/prompts`, which holds the skills of the analyst, the coach, the daily signal and the Sunday dossier, with the files read for one kind of analysis only (how to count waves, how to read a business), the webhook route texts and the scheduled jobs. `hermes/setup.sh` (or `./desk hermes setup`) applies that folder to the running instance. It creates what is missing and updates the rest.

A job file marked `direct: yes` is delivered as written, with no model, at each run.

The daily signal (`signal-du-jour`) waits for IBKR: every quarter of an hour (:15, :30, :45) from 08:15 to 21:45 on weekdays, Hermes runs its monitor script (`hermes/prompts/scripts/signal-due.py`, header `monitor:`), which asks the desk whether its account is connected to IBKR and whether today's signal is recorded, and keeps its last due line beside it (`scripts/signal-due.state` in Hermes' data). The model runs only when the signal is due, so a quiet tick costs nothing. A run where IBKR stops answering records and posts nothing, and is tried again the next hour. A weekday with no IBKR at all in that window gets no signal.

A file named `*.local.md` is yours alone: git ignores it and `hermes/setup.sh` applies it like the others, which is where a personal daily message belongs.

The simplest way is `./setup.sh` at the root of the project: it asks for the Claude key, Discord if you want it, and whether to run the voice at the desk, writes `hermes/.env` (with the key of Hermes' API, which it also gives the desk), runs `hermes/setup.sh`, then writes the routes, their secrets and the MCP host and token into the desk (`npm run set-hermes`). By hand, copy `hermes/.env.template` to `hermes/.env` and fill in the Claude key and the desk MCP token, then run `hermes/setup.sh`. It starts the container, creates the webhook routes and the scheduled jobs (the Friday review and the Sunday dossiers) and prints what the Settings view needs. The engine MCP listener must bind the gateway of that Docker network, `172.30.0.1` by default. Set it in Settings, Hermes, MCP host.

Discord is optional. Without a bot and a channel in `hermes/.env`, the reviews and dossiers go to Hermes' log, the answers of his scheduled jobs (the daily signal among them) stay in his files, and all of them are recorded in the desk as well. The alert route is left out: it delivers its messages as written, to Discord alone, and the desk keeps it off until Discord is set. To add Discord later, fill in `DISCORD_BOT_TOKEN`, `DISCORD_ALLOWED_USERS` and `DISCORD_HOME_CHANNEL`, then run `./setup.sh` again: it turns Discord on and sends the routes and jobs there. One Discord bot token serves one Hermes gateway at a time: two instances started with the same token cut each other off.

Run by Docker Compose (`docker-compose.yml` at the root of the project), Hermes needs none of this: the page takes the Claude key and Discord, the desk writes them in a volume it shares with the one-shot `hermes-setup` service, which runs `hermes/setup.sh` inside Hermes' image, then restarts Hermes. The desk makes the MCP token, the key of Hermes' API and each route's secret itself, and fills in its own Settings. A new key, a new version of the prompts or of Hermes takes a few minutes: the setup runs every step again. A start where nothing changed skips it; to run it whole all the same, delete `.flight-desk-applied` in Hermes' data and start again.

The container has no access to the rest of the machine. It only sees its own data folder and the prompts. There is no Docker socket, no new privileges, every kernel capability is dropped except the five needed at start, and the number of processes is capped. It can reach the engine MCP tools (read only), Discord and the model API, nothing else.

The prompts folder is described in [`hermes/prompts/README.md`](../hermes/prompts/README.md).

## The Claude key

Hermes runs on Claude, each task on [its own model](#what-it-costs): that is what it is tuned and tried on. It needs an API key, billed per use to your Anthropic account, even if you already pay for a Claude plan.

1. On the Claude Console's [API keys page](https://platform.claude.com/keys/api-keys), create a key for the desk alone:
   - **Scope**: one workspace. A key scoped to the whole organization does not work with Hermes.
   - **Expires**: this cannot be changed later, and Hermes stops on that day until you give another key. **Never** if you would rather replace it yourself from time to time.
   - **Linked account**: you.
2. Give it to the desk: in the first steps or Settings › Hermes under Docker Compose, where the desk tries it on Anthropic before keeping it; or to `./setup.sh`, which asks for it without trying it. By hand, it is `ANTHROPIC_API_KEY` in `hermes/.env`, then run `hermes/setup.sh`.
3. Set a monthly [spend limit](https://platform.claude.com/spending/spend-limits), for the organization or for that workspace.

The key stays on your machine, in a file its owner alone can read. The page never shows it again.

**On a Max, Ultra or Team plan**, you have [API credits each month](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers). Claim them on claude.ai for the Console organization your key belongs to: Hermes spends them before any credit you buy. Free, Pro and Enterprise plans have none.

A key the desk accepts can still have no credit behind it: Hermes then fails at its first answer. The balance is on the Console's [Billing page](https://platform.claude.com/spending/billing).

## Another model

The desk supports Claude only. Hermes Agent itself runs on other providers, and the setup passes these settings on, at your own risk: the analyses, the drawings and the prepared orders all go through the desk's tools, which a small model often misses. In `hermes/.env`, then run `hermes/setup.sh`:

| Variable | What it holds |
|---|---|
| `HERMES_PROVIDER` | the provider's id, as `docker exec -it flight-desk-hermes hermes model` lists them: `openrouter`, `openai-api`, `custom` for a server of yours… |
| `HERMES_MODEL` | the model, for every task, as that provider names it (`HERMES_MODEL_ANALYST`, `_DESK`, `_VOICE`: one of its own for a task) |
| `HERMES_PROVIDER_KEY` | its API key, if it takes one |
| `HERMES_PROVIDER_URL` | the address of your server, for `custom` (Ollama on the same machine: `http://host.docker.internal:11434/v1`) |

Under Docker Compose, the same four are files of `/app/secrets` in the `desk` container: `model_provider`, `model_name`, `model_key` and `model_url`. Then `docker compose restart hermes-setup` and, once its log says it is done, `docker compose restart hermes`.

To go back to Claude, give its key in Settings › Hermes, or empty these variables and run `hermes/setup.sh`.

## Discord

To reach Hermes from your phone. In the [Discord developer portal](https://discord.com/developers/applications), create an application, then in **Bot**: reset and copy the token, and turn on **Message Content Intent**. In **OAuth2 › URL Generator**, tick `bot`, then the permissions to view channels, send messages and read their history, open the URL and add the bot to your server. In Discord's settings, **Advanced › Developer Mode** on: a right click then copies your user ID and the channel's. These three, the token, your ID and the channel's, go in the desk's page (Settings › Hermes) under Docker Compose, or in `hermes/.env` otherwise. One bot token serves one Hermes at a time.

## What Hermes can see

Through MCP, read only: the bars of any stock the desk follows on any timeframe, every indicator computed by the engine, your drawings with the names you gave them in the object tree, fundamentals and the company calendar, the market context from IBKR (shortable shares, implied volatility and its rank, relative strength against the S&P 500 and the Nasdaq 100, market regime, the move priced by the options), IBKR's market scanner (`run_scanner`: the day's top gainers or losers, the most active, unusual volume, nearest a 52-week high or low, on US, Euronext Paris, Xetra or Hong Kong stocks, kept five minutes; the morning's `Signal` runs one or two scans and checks a candidate on its chart before naming it, its first `get_bars` having the desk follow it), the account and the trades with their setups and the mistakes you tagged (the real account's whatever account the desk is on, `account: live`: from its journal and the snapshot of positions and value the last live session left, taken every minute while connected), the rules with your lists of setups and mistakes, the alerts sent, the news tab's headlines (`get_news`), and its own track record (each bias on a daily or longer chart scored five and twenty sessions later on the stock's move net of the S&P 500's, a plan by which of its target or stop the daily highs and lows touched first within twenty sessions, a day touching both counted as the stop; every figure with its count, no rate under five calls; intraday analyses left out). With each analysis request it also gets the chart as it was on screen, the conversation on that stock so far and the headlines over the range shown. It writes back analyses, drawings and drawing sets, verdicts (with the mistakes of your list it sees in the trade, a proposal beside your own tags), notes and proposed rules; in the lab, orders on the lab's own ledger (`lab_*` tools), never on an account. It has no order tool on the account.

Its notes go to the desk's Journal page, sorted by kind into sections: Signals, the daily signal (`signal`); By stock, the Sunday note on each stock of the real account (`note` with its symbol); Reviews, the week's (`weekly`) and the observation month's (`review`); and Conversations, the notes of a conversation at the desk (`conversation`). A note about no stock, such as a Sunday note written before notes carried their stock, shows under All only. The Journal's button counts the notes you have not read yet, the same in every browser (the engine keeps the newest note seen, per account), and the notes unread when you open it are marked new for that visit. A note kept while the desk is open also shows at the top right of the screen, without a sound, and a click opens its section; in the system's notifications too while the tab is hidden, if the browser allows them.

## Settings in the desk

Three webhook routes (alerts, observation review, chart analyses; a fourth for the lab, off for now) and one MCP connection are set in the Settings view (the cog icon), without restarting the desk: the alerts' route under Notifications, the rest under Hermes, Link with the desk. `./setup.sh` fills them in for the included instance; the steps below are for doing it by hand or for another Hermes.

1. **Alerts**. The desk shows every alert itself, on screen with a sound (Settings › Notifications), and mails it when an SMTP account is set there. This route adds Discord: `flight-desk` in direct delivery (no model). Enter its address and secret in Settings › Notifications, Alerts on Discord. A test alert button is available. The table at the top of Settings › Notifications says which kinds of news go to Discord, to the phone and by mail; the screen and the journal keep them all. This route also carries the price alerts set on the chart, each sent once when the price reaches it, or, for an alert on a bar's close, when a bar of its unit (5 min to 1 day, the regular session's) closes beyond it.
2. **MCP**. In Settings, open the connection on the gateway of the Hermes Docker network (`172.30.0.1` for the included instance), port 8652, and generate a token. On the Hermes side, the token goes in `/opt/data/.env` as `FLIGHT_DESK_MCP_TOKEN`, and `config.yaml` declares the server:
   ```yaml
   mcp_servers:
     flight-desk:
       url: http://172.30.0.1:8652/mcp
       headers:
         Authorization: "Bearer ${FLIGHT_DESK_MCP_TOKEN}"
   ```
3. **Observation review**. Route `flight-desk-coach`, with a model and the `flight-desk-coach` skill. Enter its address and secret in Settings. It receives one request at the end of an observation month, and nothing per trade.
4. **Chart analyses**. Route `flight-desk-analyst`, with a model and the `flight-desk-analyst` skill, bound to the Hermes profile `analyst` that runs on Claude Opus 5.5 at the `high` reasoning effort, the desk's tools loaded with the session (no tool search) (`profile:`, `model:` and `reasoning:` in the route file; `hermes/setup.sh` creates the profile, cloned from the main one, and binds the route; its URL is `/p/analyst/webhooks/flight-desk-analyst`). Enter its address and secret in Settings. Each request of the AI tab goes there with its kind: **standard** (the « Analyse standard » button), where the chart as the trader sees it is the whole brief, its indicators the only ones readable and recorded as they are, its drawings, its unit, its hours and the bars in view; a message typed in the tab when the desk has no `HERMES_API_KEY` (with it, the `desk` profile answers, see « Writing to Hermes »), whose request carries the same screen as the voice's; or **Elliott** (the « Analyse Elliott » button). The skill holds what every analysis needs; the desk gives the rest to the analysis that calls for it: the counting method and the wave rules through `get_wave_reference`, how to judge a business with a fundamental request. An analysis is a reading to test against yours, never a forecast: it says what speaks against its lean, and what would prove it wrong. Hermes answers in the desk language through `record_chart_analysis`, in one shape: the verdict, « En bref », « Niveaux » as price and meaning, « Scénarios », « À surveiller », and the technical reading under « ## Détail », which the engine requires and the desk folds. An Elliott analysis reads and carries the indicators of the chart's « Elliott Wave » template (the EWO, the volume bars, the volume profile, with the trader's settings; the EWO alone without such a template), the engine adding them when the analyst leaves them out, and ends on two scenarios, bullish and bearish, each saved as a drawing set in the object tree for the trader to apply in one click. The AI tab's « Analyse Elliott » button asks for it without a word to type. A wave count on the chart, or a question about waves, is checked against those rules and guidelines: a rule broken makes the count wrong, and says which. Hermes counts from the top down on the market's turns that `get_swings` finds over the whole history, at three degrees, and draws every pattern whole. Before writing, it checks every scenario with `check_wave_counts`: each count is held to every pattern its tool draws (impulse or diagonal, zigzag or flat, and so on), by price and by time, on both the linear and the logarithmic price scales, and comes back with the patterns it fits on each, the rules broken with their ratios, and the guidelines met; a count confirmed on one scale alone is named with its scale, the log one trusted on large or long moves. The engine sets each turn on the high or low of the bar nearby, and refuses a drawn count that fits no pattern, so Hermes counts again. The structure inside each wave is left to Hermes' reading of the reference. A hook of the profile tells the desk when a run is over: an analysis he did not record is closed at once with the reason, no credit left at the provider for one.
5. **Lab**, off for now (`LAB_ENABLED` in `shared/lab.ts`): no Lab view, no `lab_*` tools, and `setup.sh` leaves its route and its daily job out. What follows is how it works once on. Route `flight-desk-trader`, with a model and the `flight-desk-trader` skill. Enter its address and secret in Settings. In the Lab view Hermes trades alone, replaying the real daily history of forty US stocks (harvested from IBKR, or from Alpaca once its keys are set; each run pins its source at creation and plays on it to the end, and `lab_list_runs` and `lab_get_run` give its `barSource` and `companyEvents`) on a ledger of its own, from a capital, within the desk's risk limits (no waiver). Each turn, the engine posts the run's state to this route; Hermes reads and acts through the `lab_*` MCP tools (bars up to the clock, indicators, swings, a screen of the universe, orders, a versioned strategy, notes, drawings) and ends with `lab_end_turn`, saying when to be woken (after so many bars, at a fill, at a level). The run plays on until its cap of turns, a pause, its last day or the end of the history; a turn without an answer in 15 minutes leaves it stuck. The engine enforces the lab's own rules: a review of the statistics every 20 closed trades or after a 5 % fall of the NAV before any new entry, a liquidity floor, no entry in the three days before a report (company events read from Eulerpool by the universe's ISINs, dividends paid to the lab's cash on their ex-date; a run reads only the events known when it was created), IBKR's commissions and a tick of slippage. Nothing of the lab reaches a broker: the `lab_*` tools are the one place Hermes places orders, on the lab's ledger only. From a strategy the lab has proved (60 closed trades, drawdown within 10 %), Hermes may write *proposals* for the paper account (`lab_propose_trade`, the daily job `Propositions Flight Desk` at 15:00 on weekdays, in Hermes' zone: `TZ` of `hermes/.env`): the trader opens one in the ticket, where every guard applies, or dismisses it; a proposal is never an order. The Lab view shows each trade in full (its plan at entry, every stop move and cancel Hermes made, why it left, its result in R with its excursions, and the trade on its chart), each strategy version's rules beside its research note, and where the version stands on the way to proposals.

## Voice at the desk

Cmd+E (Ctrl+E on Linux and Windows), on any page, opens a spoken conversation with Hermes about the chart, and is the
one key of it: press it, talk as long as you need, pauses included, press it again to send, and Hermes answers; pressed
while he thinks or speaks, it cuts him off and listens. Escape closes the conversation. The voice bar has the same two
as buttons, and « Parler à Hermes », beside Hermes' bubble on the chart, opens it without a keyboard; the bar then takes
its place at the foot of the screen, over the side column, clear of the chart (under the thumb on a phone). A microphone the browser does not give is said plainly: refused, none
found, or a page reached in plain HTTP over the network (browsers open the microphone only over HTTPS or on localhost). Settings › Hermes turns the voice off, or makes the end of a pause of about a second send your sentence
instead of the key (« Fin de phrase : au silence »), your voice over Hermes then cutting him off.
`./setup.sh` sets it up when you say yes to the voice: it starts two speech servers with Hermes (the `voice` profile of
`hermes/docker-compose.yml`: NVIDIA's Canary 1B v2 to hear you, Kyutai's Pocket TTS to speak, both on the CPU, about
4 GB of memory, the models downloaded at the first start) and gives the desk the key of Hermes' API. Its voice speaks
`VOICE_LANGUAGE` of `hermes/.env`, the desk's language, with the voice `VOICE_NAME` (`charles` by default): any voice of
[Pocket TTS's catalogue](https://huggingface.co/kyutai/tts-voices), each under its own licence. Change them there, run
`./setup.sh` again (it gives the voice's name to the desk), then `./desk hermes start`. With the one compose file, set
`VOICE_LANGUAGE` and `VOICE_NAME` in the `.env` beside it. By hand, the engine needs three things, set in `.env`:

- `HERMES_API_KEY`: the key of Hermes' OpenAI-format API (the one in `hermes/.env`). Without it the voice is off.
- `VOICE_STT`: a [Wyoming](https://github.com/rhasspy/wyoming) speech-to-text server, `host:port` (default
  `127.0.0.1:10300`), such as [wyoming-faster-whisper](https://github.com/rhasspy/wyoming-faster-whisper).
- `VOICE_TTS`: a Wyoming text-to-speech server (default `127.0.0.1:10200`), such as
  [wyoming-piper](https://github.com/rhasspy/wyoming-piper), with `VOICE_NAME` the voice to read with
  (default `charles`, a Pocket TTS voice). A server that takes its text as it streams starts speaking sooner.

The conversation is in the desk's language, English or French: the speech-to-text server is told which, Hermes
answers in it, and the text-to-speech voice should speak it.

The page sends each turn as 16 kHz audio, a minute at most (sent as it is when it reaches that), with the chart as you
see it; the engine transcribes it, in pieces of 15 s at most cut at your pauses (Canary drops words past some 30 s at
once), while it reads that screen, sends both to Hermes' `desk` profile (Sonnet), and streams the spoken answer back.
The screen is the stock, its unit and hours (regular or extended), the range in view, every indicator shown with your
settings and its values, every drawing on screen, the position, working orders and price alerts on the stock, and its
news over the range in view and the week before (Alpaca's, US stocks only; without its keys Hermes says he cannot see
them). Hermes gets a summary of it with each turn and the whole of it through `get_screen`; a part the desk cannot read
is told to him as such. Nothing is written down unless you
ask Hermes to note the conversation: the note goes to the Journal page, with the stock you talked about, and shows in
Hermes' window on that stock's chart.

While you talk, Hermes drives the desk through the engine's MCP tools: `show_on_desk` (a stock, a unit of time, a page,
a watchlist), `set_indicators`, `draw_on_chart`, `set_price_alert` (on a touch, or on a bar's close with `closeUnit`), `request_analysis` (the answer comes in his window),
and `prepare_order`, `prepare_exit`, `prepare_order_change`, `prepare_cancel`. Those four only fill the ticket: the
order, its new price or its cancel leaves when you confirm it. Each act shows as a card under the voice bar, on the page
that talks and no other; out of a conversation the tools refuse.

He also draws by himself what his answer rests on, a level, a zone, a divergence on its indicator: four drawings at most
on a stock, each answer's in place of the last ones. Move one and it is yours: it stays. What you ask him to draw stays
too.

## Writing to Hermes, and what he knows of you

A message typed in Hermes' window is answered by the same Hermes as the voice (the `desk` profile), with the same chart
and the same tools; the buttons « Analyse » still go to the analyst. Without `HERMES_API_KEY`, a typed message goes to
the analyst as well.

Each exchange, spoken or typed, carries your record on the account: the rules you adopted, the last four weekly reviews
(their main error and what to work on) and the month's, the mistakes you tagged over 90 days, the orders sent past a
limit over 30 days, your day so far and the ticket's own warning on the stock. Before a trade he gives the one objection
that record or the chart holds, once, then his view; he never argues against an exit or a stop. In discreet mode the
record reaches him without amounts.

## Home Assistant (optional)

Off until you set it:

- **Hermes in Assist.** The route `flight-desk-voice` runs on the profile `voice` (Claude Haiku, no reasoning), reached through Hermes' OpenAI-format API (`/p/voice/v1`, key `HERMES_API_KEY`): give that address, model and key to Home Assistant's OpenAI-compatible conversation agent. With `HOMEASSISTANT_TOKEN` (a plain user's long-lived token, not an admin's) in `hermes/.env`, the profile also reaches Home Assistant's MCP server and drives what Assist exposes. Your own wording of that profile goes in `hermes/prompts/profiles/voice.local.md`, never committed.

## What it costs

The desk is free; Hermes is billed by Anthropic, per token, to [your key](#the-claude-key). What spends, and on which model:

| Part | When | Model (default) |
|---|---|---|
| Chart analyses (`analyst`) | each one you ask for | Claude Opus 5.5, high reasoning: the dearest call of the desk |
| Talking or writing at the desk (`desk`) | each exchange | Claude Sonnet 5.5, no reasoning |
| Home Assistant voice (`voice`) | each exchange | Claude Haiku 5.5, no reasoning |
| Coaching and verdicts (`flight-desk-coach`) | each trade closed | the main profile: Claude Opus 5.5 |
| The lab (`trader`), off for now | each lab session | its profile, cloned from the main one: Claude Opus 5.5 |
| `signal-du-jour`: the morning's candidates | weekdays, once IBKR answers from 08:15 | the main profile |
| `flight-desk-trader-live`: paper trades from a proved strategy | weekdays 15:00 | the main profile |
| `flight-desk-weekly`: the week's review | Fridays 22:30 | the main profile |
| `dossiers-flight-desk`: the week ahead's files | Sundays 18:00 | the main profile |
| Alerts to Discord (`flight-desk`) | each alert | none: delivered as written |

To spend less, in `hermes/.env`, then run `hermes/setup.sh` again:

- `HERMES_JOBS_OFF="signal-du-jour dossiers-flight-desk"`: the scheduled jobs you do not want, by their file's name in `hermes/prompts/jobs` (paused if Hermes has them).
- `HERMES_MODEL_ANALYST=claude-sonnet-5-5`, `HERMES_REASONING_ANALYST=medium`: a cheaper model or effort for a route's profile (`ANALYST`, `DESK`, `VOICE`, `TRADER`).
- `HERMES_MODEL=claude-sonnet-5-5`: the main profile's model.

To cap the bill whatever happens, set a monthly [spend limit](https://platform.claude.com/spending/spend-limits) in the Claude Console, for the organization or for the key's workspace; its [Usage page](https://platform.claude.com/spending/api-usage) shows what each day cost.

