name: Flight Desk proposals
was: Propositions Flight Desk
schedule: 0 15 * * 1-5
skill: flight-desk-trader
deliver: local
off: yes

Proposals for the paper account: follow the flight-desk-trader skill, section "Proposals for the paper account". With lab_list_runs, find a run whose strategy version in force has at least 60 closed trades and a drawdown of 10% at most (lab_get_stats, since_version); without such a run, answer in one line that no strategy is proven in the lab yet, and stop. Otherwise read its strategy (lab_get_strategy), screen the desk's watchlist (list_watchlists, then get_bars and get_indicators on its stocks, in 1D) for its setups as written, and for each clean setup, two at most, record a proposal with lab_propose_trade (today's market price). Then answer in a short message in English: the proposals with stock, side, entry, stop, target and setup, or that there is nothing today.
