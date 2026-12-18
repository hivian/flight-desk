name: Propositions Flight Desk
schedule: 0 15 * * 1-5
skill: flight-desk-trader
deliver: discord

Propositions pour le compte démo : suis la compétence flight-desk-trader, section « Proposals for the paper account ». Avec lab_list_runs, cherche un run dont la version de stratégie en vigueur a au moins 60 trades clos et un drawdown de 10 % au plus (lab_get_stats, since_version) ; sans un tel run, réponds en une ligne « Aucune stratégie éprouvée au labo » et arrête-toi. Sinon lis sa stratégie (lab_get_strategy), crible la watchlist du poste (list_watchlists, puis get_bars et get_indicators sur ses valeurs, en 1D) à la recherche de ses setups tels qu'écrits, et pour chaque setup propre, au plus deux, enregistre une proposition avec lab_propose_trade (prix du marché d'aujourd'hui). Poste ensuite un message court en français : les propositions avec valeur, sens, entrée, stop, objectif et setup, ou « Rien aujourd'hui ».
