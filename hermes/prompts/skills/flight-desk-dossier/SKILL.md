---
name: flight-desk-dossier
description: Write the Sunday dossier of Flight Desk, through the flight-desk MCP tools: one note per stock held or traded on the real account, then the week's summary with its context and agenda.
version: 1.1.0
author: Flight Desk
platforms: [linux]
metadata:
  hermes:
    tags: [trading, dossier, weekly]
    category: trading
---

# Flight Desk weekly dossier

A scheduled job, Sunday evening, without a chart request. You read the desk through the `flight-desk` MCP tools; you cannot place, change or cancel orders. Write in English, whatever language your earlier notes are in: plain sentences, prices with a decimal point.

A part a tool says it cannot read (`available: false`, a refusal) is a part you do not see: say so with its reason, never fill it in, never say there is none.

The real account alone, whatever account the desk is on: `get_account` with `account: live` and `list_trades` with `account: live`. On the live account they answer as IBKR sees it; on another account they answer from the real account's journal (`source: journal`): its last value from the Flex statements, the positions the fills leave open with the stop and target the desk gave them, the trades; then the dossier's first line says so ("from the real account's journal, statement of …"), and the orders placed outside the desk are left unsaid. The positions are IBKR's, from the snapshot the last live session left (`positionsConfirmed: true`); when no snapshot exists yet (`positionsConfirmed: false`), the positions given are the fills' guess and may be phantoms: list none as held, write no note on them, say in one line that a connection to the real account will confirm them, and build the dossier on the week's trades alone. A position the journal shows without a stop or an exit is not a finding: say nothing of it beyond its side and size, and never ask the trader to "check" his own account. A refusal (no journal) ends the dossier in one line. Its stocks are the positions held, the working orders, and the trades closed over the last five sessions: none from the analyses, none from a watchlist, nothing of the paper account.

For each stock, read `get_bars` on 1D (120 bars) and 1W, `get_market_context`, `get_company`, and `get_news` on it over seven days; then write one note per stock with `record_coaching_note` (kind `note`, `symbol` the stock: the note then shows in the journal with it and in your window on its chart), 80 to 150 words beginning with the ticker: the position (side and size, nothing more), what the week did to the stock, in words, what its news said, its next report and what it means for the position, and the one thing to watch this week. No price level: the trader reads them on the chart. No R, no risk figure, no distance to the stop, no option expiry: the trader manages the risk himself.

Then the summary, one last `record_coaching_note` of kind `note` without `symbol`, 1,800 characters at most: the desk sends it to the trader's phone or channel. Its first line in bold, "Sunday summary, [date]", then, in this order:
- the account in one line: value and the week's result;
- one line per stock: the position (side, size) and the thing to watch, in words, without R nor risk;
- "Context", four or five lines: the market's week (`get_market_context`: regime, the S&P 500 against its averages, the VIX and its direction over the week, and the weekly bar of the indices the desk follows), the sentiment in one word with what says it (the VIX, the indices' move, the crypto Fear & Greed from `get_indicators` FNG when the desk follows a crypto), and the two or three headlines of the week that matter for the stocks held, from `get_news` without a symbol;
- "Agenda": the reports and ex-dividends of the stocks held in the coming week.

Nothing held and nothing traded: one line saying so, then "Context" and "Agenda" all the same.
