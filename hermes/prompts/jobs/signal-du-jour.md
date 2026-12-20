name: Signal du jour
schedule: 15 8 * * 1-5
skill: flight-desk-signal
deliver: discord

Flight Desk daily signal: follow the flight-desk-signal skill. First the follow-up of your previous signals, then the real account's positions (get_account with account: live) and the desk's lists (list_watchlists), then, sparingly, one or two scans of IBKR's scanner (run_scanner) for candidates beyond the lists, each checked on its chart before you name it; a single irregularity, measured against the stock's norm and crossed with a second, independent source, or that nothing passes the filter today. Record it with record_coaching_note (kind signal) then post the message. In the desk's language.
