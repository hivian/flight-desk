# Design system

Flight Desk takes the colour code of Airbus flight displays (ECAM): each colour has a single meaning. Cyan is what the
pilot selects, green what is well, amber caution, red danger, white the values; the artificial horizon gives the sky
blue and the copper of the ground. No magenta nor purple, no orange (in a cockpit, orange reads as caution and is
mistaken for amber, copper and red: ΔE 12 to 14, under the threshold of 15). The tokens live in `web/src/styles.css`
(dark theme in `@theme`, light theme under `:root[data-theme="light"]`); the chart reads them through
`web/src/tokens.ts`.

## Roles

| Role | Token | Dark | Light | Use |
|---|---|---|---|---|
| Primary | `primary` / `on-primary` | `#e8e9e4` / `#181c20` | `#0b0e14` / `#f8f9fb` | A screen's decisive action: send, confirm, save. Solid ink, never mistaken for a P&L. |
| Accent, the plan | `set` / `on-set` | `#52d3ea` / `#13161c` | `#0b6a83` / `#ffffff` | The cyan of the values the pilot selects: selection, focus, active tab, and all that touches the trade's plan (entry line, position tool, the ticket's risk bar, the handles of a selected drawing). Never for data. |
| Secondary | `rule-strong` → `set` on hover | | | The other actions: an outline, `ink-2` text. |
| Gain | `good` / `good-ink` | `#3fae66` / `#6fd496` | `#127a3e` / `#0d6633` | Kept for a gain and for what is well. |
| Loss, danger | `critical` / `critical-ink` | `#d94a42` / `#ff8a80` | `#c42b2b` / `#a3201f` | Kept for a loss, a stop, the emergency stop, the live account. |
| Caution | `warning` | `#f3ad3d` | `#8a4b00` | Kept for alerts, and for the daily signal in Hermes' journal. |
| Hermes | `hermes` | `#f4c534` | `#6b4f0f` | The gold of his caduceus: his mark (his window's title, the head of each answer, an empty conversation), the rule at the left of his answers, his mark breathing while you wait. His bubble at the bottom right and his voice bar are a lamp (`hermes-bubble`, `hermes-voice`): dark glass and gold `#f4c534` at night, pale glass and dark gold by day, the same gold glow in both; the badge of the answers to read in the same gold, like the one of the unread notes on the Journal in the views' column ("9+" past nine) and the rule of a new note's notice. Never for a figure nor an action. |
| Surfaces | `night`, `panel`, `raised` | `#181c20`, `#252b30`, `#30373d` | `#f0f2f6`, `#e1e5ec`, `#f8f9fb` | Content and chart; the bars around; fields and selections. |
| Rules | `rule`, `rule-strong` | `#3a4249`, `#4f5861` | `#c3c9d4`, `#9aa2b1` | Dividers; button outlines. |
| Inks | `ink`, `ink-2`, `muted` | `#e8e9e4`, `#b9bfbf`, `#9aa3a7` | `#0b0e14`, `#2a2f3a`, `#4a505c` | What is read; secondary text; labels. The data of the pages (curves, points) is in `ink`. |

Every text and accent reaches 4.5:1 on every surface.

## Chart data

Three hues, checked for colour-blind separation and normal vision on each background, all pairs together (the dataviz
method): `series-1` copper (`#c06d33` / `#a04a0d`), `series-3` sky blue (`#4687d8` / `#2b61b6`), `series-4` teal
(`#24997f` / `#027051`, also the colour of free drawings). `series-5` joins them, the ECAM's white (`#c5ccd6`, slate
`#3d4452` in the light theme), and `series-2`, the yellow (`#e6c84a` / `#7c5f08`), out of the defaults. A fourth
saturated hue that passes the validator exists only in pink or purple: hence the white. The oscillators' levels are in
`level`. The candles stay sober (white and black in the light theme, like the trader's TradingView chart). Fibonacci
drawings keep TradingView's colours, set level by level.

Each indicator's value of the day is tagged on its pane's axis, in `night` ink on the colour of its curve or bar: any
colour a curve or a bar can take (the series, `series-6`, the volume's greys, `level`, the histograms' inks) therefore
contrasts at 4.5:1 at least with `night`, in both themes, and stays solid (`web/src/chart/value-tags.test.ts`). An
unticked curve or a folded pane has no tag.

The tags of one axis never hide one another (`web/src/chart/axis-tags.ts`): the indicators' and, on the price axis, the
last price, the plan (entry, stop, target), the position, the orders, the alerts and the price outside regular hours.
Each stays as near its value as it can; two that overlap move apart, in the order of the values, by the fewest pixels
in total, without leaving the pane (a pane too short for all of them spreads them evenly). The number written is always
the true value: only the tag moves, and a line ties it to its exact level on the axis, as on TradingView. A value out
of the pane waits at the edge it went past, a triangle pointing to it (except the account's lines, whose tag on the
chart already says so). A tick that a tag covers, even in part, is hidden.

## Identity

An avionics panel: steel grey metal in the dark theme, light grey in the light one; the top bar and the sign-in panel
are treated as metal (`panel-metal`: a highlight at the top, a groove at the bottom).

- Hermes (`AnalysesPanel.tsx`, `Caduceus`): the caduceus, a winged staff with two snakes, drawn in SVG in the `hermes`
  colour. It signs his bubble (`HermesBubble`, a round lamp fixed at the bottom right: dark glass like the other lamps,
  a glowing gold light, a wider halo on hover and while the window is open, 48 px), the title of his window
  (`HermesWindow`, which moves and grows out of the bubble), the head of each answer ("☤ Hermes" and a gold rule at the
  left of the text), the empty conversation, and breathes while you wait, in place of the generic ring. The voice bar
  (`VoiceBar.tsx`) is the same lamp lying down: the state above the sound bars, then the next step on a solid gold
  button ("Interrupt", muted) with its shortcut at 10 px. Its edge lights only while the microphone is open. A failure
  is written above it, never in the state's place.
- Logo (`web/src/Brand.tsx`, `web/public/favicon.svg`): an artificial horizon whose horizon is a rising price curve,
  the yellow aircraft symbol ringed in dark above it. Fixed colours whatever the theme, like a marking.
- The name in stencil, Saira Stencil One (`font-stencil`), like a marking on a fuselage: the sign-in screen, and the top
  bar from 1,760 px.
- Sign-in screen (`LoginGate.tsx`, classes `cockpit`, `login-panel`, `bezel-plate`): a night sky seen from the cockpit
  whatever the theme, from deep blue to blue-green at the horizon, a few twinkling stars, and three price curves in
  layers for the terrain (synthetic vision), the nearest one lit, its last price pulsing. Still when the system asks for
  less motion, drawn at 30 frames a second otherwise, and kept as it is on a resize. Logo and name laid on the sky, the
  password in a screwed plate whose field keeps the night in both themes; a single state line under the field (a mistake
  in red, the engine or the session in amber, "Checking…" and caps lock in grey), the button never greyed out, a wrong
  password selected again. Nothing until the engine has answered: a desk already open never sees the screen go by.
- Setup (`Onboarding.tsx`): the same night sky, the six steps numbered above (ticked once passed, the current one in
  cyan), a screwed plate per step, with a title, a sentence of intent, the content, then the buttons at the right, the
  main action last. The first two (welcome, account) come before the account exists; the others over the desk, in a
  full-screen dialog, kept as a preference so that a reload comes back to them. Always in the night's colours: the theme
  is chosen later, in Settings.
- Lamps (`Annunciator`, class `annunciator`): dark glass lit in the state's colour, the same in both themes. Green for
  the demo account, red for the live one, amber for the observation month, amber too while the account changes. Kept for
  the states that must stay in sight at all times.
- IBKR's two accounts (`AccountName`): « IBKR » in the desk's own type, in a thin frame of the text's colour, before the
  name, in the account menu, on the setup's cards, and on the lamp from 1280 px: under it the bar keeps that room for the
  chart's tools and, on a phone, for the stock's next report. Never on the Simulation, and never IBKR's logo without their written consent.
- Hermes' journal (`JournalView.tsx`): each note carries a badge and a rule at the left in its section's accent, echoed
  by a dot in the filter. Amber for the signals (the day's irregularity, which asks for a look), cyan for the reviews
  (they judge the plan), ink for the conversations, a quiet grey for the notes by stock and the others. Hermes' gold is
  left out: at ΔE 9.5 from the amber, the two cannot be told apart. A note not read yet on opening carries "New" in ink
  on a `rule` badge, for the length of the visit.

## Typography

Atkinson Hyperlegible for words, as on the site, and B612 (the typeface of Airbus cockpits) for every figure
(`tabular-nums`: digits of one width, comma and colon kept tight). Scale: 12 (`2xs`, labels, data), 14 (text), 15
(`base`), 20 (`figure`, key figures), 28 (`display`). Bold for titles and primary actions only.

On a phone (under 1100 px), the same names go up a size: 14, 15, 17, 22 and 32; 13, 14, 16, 20 and 32 under 380 px wide.
Nothing under 12 px.

## Shapes and elevation

A 3 px radius for controls (`rounded-control`), 6 px for windows. Panels are flat; only menus (`shadow-pop`) and windows
(`shadow-dialog`) cast a shadow.

## On a phone

- Windows and menus are sheets at the foot of the screen: the handle is pulled down to close, the height follows the
  keyboard (`--keyboard`). Only the mantra stays in the middle (`in-the-middle`).
- A target is 44 px at least (`touch`), an icon 20 px at least; the cross is drawn (`<Cross />`).
- No row slides sideways: what does not fit goes into a menu, named in full.

## Components

In `styles.css`, layer `components`:

- `btn` + `btn-primary` | `btn-secondary` | `btn-danger` | `btn-ghost`, and `btn-sm` for the small ones.
- `field` for fields (`rule` border, `raised` background, the accent on focus, red when `aria-invalid`).
- Checkboxes take the accent.

A new screen does not write its own button or field colours: it takes these classes.

## Indicators

One colour per role, the same in every indicator (`ROLE` in `web/src/chart/indicator-catalog.ts`):

| Role | Colour | Examples |
|---|---|---|
| Main line of an oscillator | white `series-5` | RSI, MACD, stochastic K, ROC, OBV, ATR, ADR%, CCI, ADX, Bollinger bands |
| Signal, average of a line | copper `series-1` | the RSI's average, the MACD's signal, stochastic D, ADXR, Bollinger's middle line |
| Third line, low markers | teal `series-4` | stochastic J, low fractals |
| Reference price | sky blue `series-3` | VWAP |
| Move up, move down | teal, sky blue | +DI, −DI |
| Levels | grey `level`, dashed 3/3, the zone between the two extremes at 8% of the main line | RSI and KDJ 70/30 and 80/20, CCI ±100, %R −20/−80, ADX 25, the zero of the MACD, the ROC and the AO |
| Volume profile | a single blue `profile`, the sellers lighter, the POC in gold `profile-poc` | volume profile |
| Opens | day in ink `ink-2`, week in blue `open-week`, month in purple `open-month`, year in white `series-5` | DO WO MO YO, and the previous ones dashed |

Moving averages (simple and exponential): the colour follows the horizon, never the rank. Copper up to 21 candles, teal
up to 60, sky blue up to 120, white beyond; two averages of one horizon never share a hue. The yellow (`series-2`) is
given to no line by default: it is left for the trader to choose.

Lines of 1.5 px by default (set from 1 to 3). A zone's background (the RSI's band, Bollinger's channel) at 8% of the
colour of its edges; Fibonacci's bands at 6%. The histograms of the MACD, the EWO and the AO in the inks of gain and
loss: a bar moving away from zero in full colour, one coming back faded to 65%, never hollow (the axis tag keeps the full
colour); the same for low volume. Volume bars: grey day to day, teal and copper for high volume, white for churn.
Fibonacci: TradingView's colours, adjustable.
