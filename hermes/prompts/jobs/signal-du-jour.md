name: Signal du jour
schedule: 15-59/15 8-21 * * 1-5
skill: flight-desk-signal
monitor: signal-due.py
deliver: discord

Flight Desk daily signal. Its monitor (signal-due.py) wakes you once IBKR answers and no signal is recorded today. Go on only if the monitor's current output reads `due` followed by today's date; on any other output, or when list_coaching_notes already holds a signal written today, reply exactly [SILENT] and nothing else. Then follow the flight-desk-signal skill. First the follow-up of your previous signals, then the real account's positions (get_account with account: live) and the desk's lists (list_watchlists), then, sparingly, one or two scans of IBKR's scanner (run_scanner) for candidates beyond the lists, each checked on its chart before you name it; a single irregularity, measured against the stock's norm and crossed with a second, independent source, or that nothing passes the filter today. Record it with record_coaching_note (kind signal) then post the message. If IBKR does not answer during the run, record nothing and reply exactly [SILENT]: the monitor wakes you again within the hour. In the desk's language (language in get_account's answer).
