# CLAUDE.md

Flight Desk, poste de trading personnel : graphique avec indicateurs et outils de dessin, ticket d'ordre envoyé à IBKR, registre de décisions, contrôle du risque avant l'ordre et analyse IA. Actions uniquement. Feuille de route : `docs/PLAN.md`.

La section Performances (PEA Fortuneo, DeGiro, rendements annuels) reste dans `trading-journal` et n'est pas reprise ici.

## Stack

| Couche | Choix |
|---|---|
| Langage | TypeScript strict partout, Node 24 exécute les `.ts` directement (pas de build côté moteur) |
| Moteur | Fastify 5 (HTTP, SSE, sert le web en prod), `better-sqlite3`, `zod` 4, `@stoqey/ib` (TWS API, via IB Gateway). À venir : `@anthropic-ai/sdk` |
| Web | React 19 + Vite, KLineChart 10 (graphique, indicateurs, dessins, outil de position), Tailwind CSS 4. TanStack Query le jour où une liste serveur arrive (trades, ordres) |
| Courtier | IB Gateway + IBC en Docker (`gateway/docker-compose.yml`, `npm run gateway`, secrets et `.env` du dossier ignorés par git) : `ib-gateway` (démo, 127.0.0.1:4002, connexion automatique) et `ib-gateway-live` (réel, 127.0.0.1:4001, sans identifiants, connexion à la main dans sa fenêtre VNC 127.0.0.1:5900) |
| Tests | Vitest ; routes testées avec `app.inject()` de Fastify ; parcours navigateur avec Playwright ; suite IBKR démo à part |

## Commandes

```bash
./desk status       # moteur (service systemd), page, passerelles IBKR et Hermes en un coup d'œil ; ./desk seul liste les commandes
./desk restart      # start, stop, restart du service flight-desk ; attend que le moteur réponde sur 127.0.0.1:8650. Le service (deploy/flight-desk.service,
                    # ExecStartPost) relance Hermes dès que le moteur répond, quel que soit le déclencheur : sa connexion MCP, partagée entre ses
                    # profils, ne survit pas à un redémarrage du moteur pour les profils de route (l'analyste a répondu sans aucun outil du poste
                    # le 1er déc. 2026, la demande restée « en cours » : annuler et relancer). Après un changement du fichier : cp + daemon-reload
./desk logs         # journal du moteur en continu ; ./desk logs "1 hour ago" pour une période ; ./desk errors : avertissements et erreurs seuls
./desk update       # git pull, npm install, build, restart
./desk dev          # moteur avec rechargement dans le terminal, le service arrêté pendant ce temps et relancé à la sortie
./desk gateway logs # start, stop, restart, logs, status des deux IB Gateway (gateway/docker-compose.yml)
./desk hermes setup # Hermes du projet (hermes/) : setup, start, stop, restart, logs, status ; setup applique hermes/prompts
./desk backup       # copie de data/ dans backups/, service arrêté le temps de la copie
./setup.sh          # installation complète et idempotente : prérequis, dépendances, .env, mot de passe, passerelles, Hermes, build, service
npm run set-hermes  # écrit l'adresse MCP, le jeton (sur l'entrée standard) et les routes Hermes dans les trois bases, sans le moteur
npm run engine      # moteur sur 127.0.0.1:8650, courtier simulé (FakeGateway), base data/desk-demo.db
DESK_BROKER=ibkr npm run engine   # même moteur branché sur IB Gateway ; compte démo (4002) ou réel (4001) selon le dernier choix
systemctl --user stop flight-desk   # d'abord : le service de production (deploy/flight-desk.service) tient le même port et le même journal
npm run build && systemctl --user restart flight-desk   # mettre la production à jour ; journalctl --user -u flight-desk -f pour son journal
npm run web         # interface de dev sur 127.0.0.1:5180 seulement ; /api (et la fenêtre IB Gateway en websocket) relayé vers le moteur
                    # Le trader ouvre le poste par elle : service utilisateur flight-desk-web (deploy/flight-desk-web.service, scripts/start-web.sh),
                    # lancé au démarrage comme le moteur ; systemctl --user restart flight-desk-web, journalctl --user -u flight-desk-web
read -rs p && printf '%s' "$p" | npm run -s set-password; unset p   # mot de passe du poste, saisi masqué ; hash scrypt dans data/desk-auth.json
npm test            # unitaires et intégration (projets vitest de vite.config.ts) ; e2e et compte démo à part
npm run lint        # oxlint avec son moteur typé (oxlint-tsgolint, bâti sur TypeScript 7) : promesses oubliées, ==, switch incomplets, hooks hors règle
npm run test:unit   # logique pure (*.test.ts), hooks et vues dans jsdom (*.test.tsx) ; test:integration : base, disque, sockets, serveur, courtier simulé, fausse API IB (*.int.test.ts)
npm run test:coverage  # couverture des deux ; un module sans test unitaire ni d'intégration se couvre par l'e2e (hooks et vues React)
npm run test:e2e    # build puis, dans Chromium contre le moteur et le courtier simulé (jamais le compte réel) : parcours d'ordre, et interface (plan, volets, double-clic, échelle, thème, modèles, sections, colonne, Trades, réglages, observation, alertes de prix), et une alerte de prix envoyée au vrai Hermes (hermes-alert.e2e.test.ts : moteur lancé comme le service, courtier simulé, route des alertes reprise de data/desk-demo.db sans l'afficher ; un message Discord par passage, sautée sans route)
npm run test:paper  # vrais ordres sur le compte démo IBKR (TTE, loin du cours, annulés à la fin) ; marché européen ouvert
npm run test:paper-trades  # vrais trades d'une action sur le compte démo (MSFT, NVDA, AMZN), séance US ouverte, sinon sautés ; clients 51 à 53 ;
                    # décision de chaque essai inscrite dans data/desk-demo.db à l'envoi, trade marqué « test » à l'exécution : jugé par Hermes comme un autre
npm run test:all    # types, tests, e2e, puis les deux suites du compte démo (passerelle papier sur 127.0.0.1:4002)
npm run showcase    # démo pour montrer le poste : moteur et interface jetables (courtier simulé, trades semés), captures, vidéo légendée
                    # et page de présentation (index.html, à ouvrir dans un navigateur) dans showcase/ ou le dossier donné ; MP4 via ffmpeg, sinon WebM.
                    # Gabarit de la page : scripts/showcase/page.html
npm run typecheck   # trois passes : shared (neutre), engine (Node), web (navigateur)
npm start           # build du web puis moteur qui sert dist/web (prod)
```

Variables : `ENGINE_HOST`, `ENGINE_PORT`, `DESK_DB_PATH`, `DESK_LAB_DB_PATH`, `DESK_WEB_ROOT`, `DESK_ALLOWED_HOSTS`, `DESK_BROKER` (`fake` | `ibkr`), `IBKR_HOST`, `IBKR_PORT`, `IBKR_CLIENT_ID` : ce qu'il faut au moteur avant d'ouvrir sa base. `ALPACA_API_KEY_ID` et `ALPACA_API_SECRET_KEY` ouvrent le flux des news ; sans elles l'onglet News reste coupé. `HERMES_WEBHOOK_URL` et `HERMES_WEBHOOK_SECRET` ne sont lues qu'une fois, pour reprendre la route des alertes dans les réglages tant que le poste n'en a pas ; le reste de la configuration (Hermes : MCP et routes) vit dans la vue Réglages (`desk_setting`). `HERMES_API_KEY` (celle de `hermes/.env`) ouvre la conversation vocale (Cmd+E), avec `VOICE_STT` et `VOICE_TTS` (Canary et Pocket TTS de la maison, Wyoming, `127.0.0.1:10300` et `127.0.0.1:10200` par défaut) et `VOICE_NAME` (voix lue, `charles` par défaut) et `VOICE_HERMES_URL` (le profil `desk` de Hermes, sur Sonnet, `http://127.0.0.1:8642/p/desk/v1` par défaut ; le profil `voice`, sur Haiku, reste celui du téléphone et de la maison) ; sans la clé, la voix est coupée. Les scripts `engine` et `start` lisent `.env` à la racine s'il existe (ignoré par git). Toutes validées par zod dans `engine/src/config.ts` et lues nulle part ailleurs ; une variable vide vaut absente. La sortie du build est fixe (`dist/web`), jamais réglable.

## Dépôt public et livraison

Open source sous AGPL-3.0 (`LICENSE`). **Rien ne va directement sur `main`** : une branche, une pull request, fusionnée
en squash ; le titre de la PR devient le commit et suit Conventional Commits (`feat(chart): …`, `fix(trades): …`,
`docs: …`, `ci: …` ; `!` ou un pied `BREAKING CHANGE:` pour une rupture), vérifié par `.github/workflows/pr-title.yml`.
La CI (`ci.yml` : types, lint, tests, build, image Docker) doit être verte et à jour avec `main` ; le ruleset de `main`
l'impose (`scripts/github-settings.sh` applique tous les réglages GitHub par `gh`, sans jamais toucher la visibilité).
Versions : release-please (`release.yml`, `release-please-config.json`, `.release-please-manifest.json`) tient une PR
de version ouverte avec le CHANGELOG ; la fusionner étiquette `vX.Y.Z`, publie la release et l'image
`ghcr.io/hivian/flight-desk:X.Y.Z` et `:latest`. Avant 1.0 : `feat` monte le patch, `!` le mineur.
Image d'essai : `Dockerfile` (moteur + page, courtier simulé, `ENGINE_HOST=0.0.0.0` dans le conteneur, publié sur
`127.0.0.1` seulement), `docker-compose.yml` à la racine pour la construire. Site : `site/` (page unique en anglais,
SEO, déployée par `pages.yml`). Médias : `SHOWCASE_LANG=en npm run showcase <dossier>` puis
`scripts/showcase/publish-media.sh <dossier>` (captures WebP, film, GIF du README) ; aperçu social par
`scripts/showcase/social-preview.html`. Le guide des premiers pas (`web/src/shell/first-steps.ts`, `FirstSteps.tsx`) se
coche seul ; la démo le masque (préférence `first-steps`). Le mantra du matin est coupé tant qu'il est vide (aucun texte par défaut) ;
les Réglages proposent un exemple (deux citations de Warren Buffett et une question), la démo l'écrit pour sa capture. Dépendances mises à jour à la main (`npm outdated`, `npm update`, une PR `build(deps): …`), quand on le décide ;
Dependabot n'ouvre de PR que pour une faille connue (réglage du dépôt, pas de `.github/dependabot.yml`). Aucun texte français en dur dans un attribut JSX : le test
d'i18n le refuse.

## Structure

```
shared/
  schemas.ts      contrat moteur ↔ web : types, schémas zod, événements temps réel
  risk.ts         plan, taille, contrôles de limites, evaluateOrder (moteur et web l'utilisent tous deux)
  orders.ts       ce qu'un ordre fait à la position, une seule règle pour le moteur, la page et le courtier simulé : closesPosition,
                  roleOf/exitRole, livePrice (cours exploitable), stopPastPrice, exitThroughMarket, legIssue (testé)
  news-rules.ts   publications de chiffres américains (étiquette SPY), news critiques (le bip), valeurs suivies (US seulement)
  copy.ts         vocabulaire partagé (niveaux, sens, mode, limites, refus) : tables `translated({ msg() })` et phrases `t()`
  i18n.ts         la langue du poste (`fr`, `en`) : `t(texte, params)`, `msg()`, `translated()`, pluriels par `count`, `locale()` des nombres
  i18n-en.ts      l'anglais de chaque texte français du code, par groupes ; `engine/src/i18n-completeness.test.ts` exige qu'il soit complet et sans reste
engine/src/
  config.ts       seul lecteur des variables d'environnement, chemins ancrés sur le projet, limites par défaut
  server.ts       routes HTTP et SSE : contrôle d'origine, validation, délégation, traduction en code HTTP
                  ; un seul flux SSE par page (`/api/live/stream`) porte compte, cotations, news et bougies du graphique
                  (`?symbol=&period=`) : un navigateur ne tient que six connexions vers le poste, onglets confondus (`listen`,
                  `listenBars` dans `web/src/api.ts`)
  trading/        seul module qui écrit chez le courtier (place-order.ts : bracket d'un plan ; place-simple.ts : ordre seul) + journal des décisions
  drawings/       tracés du graphique par valeur (chart_drawing, table modifiable, `set_id` du jeu dont un tracé vient) et jeux de tracés (drawing-set-routes.ts)
  watchlist/      listes de suivi nommées (watchlist, watchlist_entry, tables modifiables) ; la première est semée depuis FIRST_WATCHLIST (`config.ts`)
  desk.ts         assemble les stockages sur une base, les vues lues partout (trades, compte) et l'écoute MCP
  fortuneo/       les relevés de courtiers à part de IBKR, Fortuneo et DeGiro (`STATEMENT_BROKERS`, colonne broker, migration 023 ; routes /api/statements/:broker) : fortuneo-statement.ts (pur, testé : les deux CSV de chaque courtier lus par leurs en-têtes, DeGiro à virgules et nombres entre guillemets, montants en euros tout compris, dividendes en devise au taux de l'opération de change dans les 3 jours, frais du compte en lignes `fee` sans valeur, sweeps flatex ignorés ; nombres français, ventes rapprochées des achats premier entré premier sorti, taxe jointe au dernier lot, dividendes encaissés, OST ignorées sans mot, dédoublonnage des lignes entre relevés, années, positions au coût, stats des ventes ; espèces = versements et retraits + net des opérations sur titres, le solde du relevé espèces en contrôle ; un export de 100 lignes exactement est dit coupé), fortuneo-store.ts (relevés gardés dans la base des listes au format du poste, celui de l'export, un par contenu, table fortuneo_file, migration 022 ; les relevés gardés bruts avant ce format y sont convertis à l'ouverture), fortuneo-routes.ts (rapport, import en JSON jusqu'à 4 Mo gardé seulement s'il apporte une opération nouvelle (prepareImport, clé par ligne normalisée : date, libellés sans accents, montants), retrait, toutes les opérations en un CSV : operationsCsv, BOM, point-virgule, virgule décimale, réimportable) ; la page décode Windows-1252 quand ce n'est pas de l'UTF-8 (fortuneo-files.ts)
  monitor/        alertes (alerts.ts, pur, testé : marge basse, perte du jour, résultats à deux jours, résultats publiés avec le BPA contre l'estimation, détachement de dividende demain, sur une position tenue), passe de surveillance avec rappel quotidien (deliver), envoi signé vers Hermes ; alertes de prix (price-alerts.ts : table price_alert de la base des listes, commune aux deux comptes ; sens fixé à la pose d'après le dernier cours, déclenchées une fois par le cours qui les atteint, poussées aux pages et envoyées à la route des alertes dans les 5 s, retentées un jour ; une valeur portant une alerte reste suivie ; price-alert-routes.ts)
  coaching/       verdicts et notes de Hermes (trade_review, coaching_note), règles de process (rules-store.ts :
                  proposées par Hermes ou écrites par le trader, adoptées, retirées ; trade_review.broken_rules), demande de bilan d'observation,
                  routes des notes, des règles et des réglages Hermes (coaching-routes.ts)
  news/           news-feed.ts : flux WebSocket des news d'Alpaca (Benzinga), relu toutes les 30 s par REST (abonné, le flux peut
                  rester muet), gardées par rubrique, chiffre publié ou valeur suivie du compte ouvert (followedStocks, main.ts), les 50 dernières dans data/news.json, poussées par SSE ; un seul flux pour tout
                  le run du moteur, quel que soit le compte
  mcp/            serveur MCP pour Hermes sur une écoute à part (relancée seulement si adresse ou port changent, un jeton neuf se vérifie à la volée : la couper perd la connexion qu'un profil de route d'Hermes ne récupère pas) : plomberie commune (common.ts : `readable` qui met les horodatages en dates de Paris par nom de champ, `refusal`, annotations), outils de lecture (dont get_company : profil et événements datés d'une valeur) et deux écritures (desk-tools.ts), jeton, état ;
                  analyses de graphique (analysis-tools.ts : get_analysis_pack, la lecture d'une analyse cadrée en un appel (la demande, l'unité demandée :
                  bougies de la plage vue et du contexte, pivots à trois degrés, indicateurs de l'analyse alignés sur les bougies ; les tracés ; en Elliott
                  les pivots de l'unité au-dessus et l'unité des sous-vagues), appelée dans le même tour que get_wave_reference, get_account,
                  get_analysis_record, get_market_context ; sorties compactes : bougies en lignes `[time, open, high, low, close, volume]` sous
                  `columns`, indicateurs à six chiffres significatifs, check_wave_counts réduit aux lignes directrices des figures qui tiennent
                  (`met`, `missed`) et aux règles cassées des autres (`broken`) ; get_analysis_request, get_news (titres de l'onglet News, par valeur ou pour le marché), get_bars, get_swings (pivots ZigZag par degré, shared/swings.ts),
                  get_indicators via shared/indicator-values.ts (avec un gabarit « Elliott Wave », refuse tout indicateur hors gabarit), get_wave_reference
                  (la référence Elliott de la compétence, servie au modèle qui n'a pas d'outil fichier ; réécrite pour un modèle le 1er déc. 2026 : règles R et lignes directrices G numérotées, toujours étiquetées, une fiche par figure au même gabarit, plus principe, degrés, extensions, troncature, canaux, ratios de Fibonacci, personnalité des vagues, séries 1-2 et 4-5, méthode de comptage, invalidations, conventions du poste ; « rien hors de ce fichier n'est une règle »), get_drawings, get_fundamentals, record_chart_analysis qui pose les tracés de Hermes,
                  ajoute aux indicateurs choisis ceux du gabarit d'indicateurs « Elliott Wave » du graphique (`analysis/required-indicators.ts`,
                  lus dans la préférence `chart` ; l'EWO seul sans gabarit) et enregistre les deux scénarios (`scenarios` haussier et baissier)
                  en jeux de tracés de l'arbre des objets (« Elliott haussier · AIR · 2026-11-28 »), le haussier appliqué sur le graphique
                  aussitôt (compétence analyste 1.23.0 ; menu « Analyse » de la bulle IA, trois choix « Analyse standard », « Analyse Elliott » et, depuis le 5 déc. 2026, « Analyse fondamentale » (`kind` fundamental : le modèle d'indicateurs dont le nom contient « fonda » en `requiredIndicators`, trouvé comme le gabarit Elliott par `requiredIndicatorsOf(prefs, kind)` ; le pack porte `fundamentals`, huit trimestres et les ratios au cours du jour ; get_indicators n'est pas borné ; la réponse enregistre le modèle ; compétence 1.33.0), « Envoyer » primaire à côté, `kind` de la demande : standard = le graphique tel qu'affiché est le brief entier, ses indicateurs seuls lisibles et enregistrés tels quels, ses tracés, sa plage ; elliott = gabarit, protocole de comptage, deux scénarios ; chat = un message tapé dans le champ de la bulle (Entrée ou « Envoyer »), réponse libre en quelques lignes dans la continuité de la conversation, sans forme fixe, acceptée par record_chart_analysis sans « ## Détail » (compétence 1.28.0) ; les deux boutons seuls lancent le cadre complet, le texte tapé en plus ; réponse en forme fixe : verdict, « En bref », « Niveaux » en « prix — sens », « Scénarios », « À surveiller », puis tout le technique sous « ## Détail », exigé par record_chart_analysis et replié par le poste, qui signe chaque réponse de la marque de Hermes, le caducée, couleur `hermes`),
                  check_wave_counts qui confronte chaque scénario de vagues aux règles et lignes directrices de la référence, figure par figure,
                  en prix et en durée, shared/elliott-rules.ts (impulsion, diagonale contractante ou en expansion, zigzag, flat, triangles contractant et en expansion, doubles et triples ; la référence dit aussi qu'une série 1-2 imbriquée se juge par les règles de chaque degré, sans règle sur la taille des 2 successives, 1er déc. 2026), sur les deux échelles (linéaire : `fits`, `patterns` ; log : `log.fits`,
                  `log.patterns`, les prix passés au logarithme avant les ratios) ; les comptages tracés calés sur les mèches et refusés s'ils
                  n'entrent dans aucune figure sur aucune des deux échelles)
  analysis/       demandes d'analyse de la bulle IA (chart_analysis, analysis-store.ts), envoi signé à la route d'analyse de Hermes (analysis-routes.ts) ; une demande
                  sans réponse en 30 min est abandonnée (`failed`, motif dans `answer`, balayage toutes les minutes dans main.ts, migration 039) et dite à la page,
                  qui la montre en rouge avec son signe ; la réponse tardive de Hermes est refusée comme une seconde réponse. À l'enregistrement
                  (`onAnalysis`, main.ts), le résultat part aussi sur Discord par la route des alertes si la case de Réglages, Notifications est
                  cochée, quelle que soit la valeur (préférence `notifications` ; analysis-notice.ts, testé : titre avec le biais, verdict,
                  « En bref », « Niveaux », coupé à 1 800 caractères)
  settings/       réglages Hermes du poste (desk_setting) : écoute MCP, hash du jeton, route avec modèle (bilan d'observation) et son secret ; desk-auth.ts :
                  mot de passe du poste et sessions
  account-history/ valeur du compte par jour (account_day) depuis le Flex Web Service d'IBKR : lecture du rapport (flex-statement.ts,
                  pur, testé), relevé toutes les 6 h (repris tous les quarts d'heure après un échec, rapport attendu jusqu'à 3 min, pas de relevé neuf à un redémarrage), requête et jeton dans desk_setting, jamais renvoyés au navigateur ; la section
                  Transactions (niveau Exécution) du même rapport ajoute aux exécutions celles d'avant le poste, sans doublon (execId) ;
                  un rapport couvre 365 jours au plus : « Récupérer les années d'avant » (Réglages) remonte avant le premier jour gardé,
                  par plages de 365 jours bout à bout (`fd`/`td` de SendRequest), une toutes les 20 s (IBKR : 10 requêtes/min par jeton),
                  jusqu'à un rapport sans aucun jour (section Equity Summary vide), dix ans au plus. Les mouvements de cash du rapport
                  sont rangés par jour : dépôts et retraits (`flows`) à part du reste (`other` : intérêts de l'emprunt sur marge,
                  dividendes, frais IBKR ; les commissions, déjà dans les trades, sont ignorées ; un type inconnu est ignoré et
                  nommé dans le journal). Un seul relevé à la fois (planifié, à la main, années d'avant) : le second attend le résultat
                  du premier ; sondage toutes les 10 s, 6 fois, sous les 10 requêtes/min d'IBKR
  fundamentals/   fondamentaux du graphique : eulerpool.ts (cinq appels à l'API Eulerpool par ISIN : comptes de résultat, de
                  trésorerie et bilan trimestriels, devise des comptes, clôtures quotidiennes ; quarterSeries, pur, testé : BPA,
                  cash-flow libre et EBITDA sur douze mois glissants, P/E, FCF Yield % et VE/EBITDA à la clôture de chaque
                  trimestre), fundamentals-store.ts (cache disque data/fundamentals/<ISIN>.json gardé une semaine, une requête à la
                  fois par ISIN, pas de nouvel essai avant une heure après un échec, mais un 5xx ou une coupure est retenté une fois après 2 s dans `fetchJson`, commun aux relevés et aux fiches : Eulerpool répond 503 par moments et 200 l'instant d'après (ALAB, 1er déc. 2026) ; compteur mensuel data/fundamentals/budget.json
                  plafonné à 90 000 requêtes sur les 100 000 du plan gratuit) ; route GET /api/fundamentals?symbol= (404 sans clé
                  EULERPOOL_API_KEY ou sans ISIN). Jamais relevé d'avance : seulement pour la valeur dont le graphique pose l'un
                  des indicateurs fondamentaux. isin-cache.ts porte ce cache (fichier par ISIN et par genre, compteur
                  commun) ; company.ts (quatre appels : profil, calendrier des résultats passés et annoncés avec BPA estimé et
                  réel, dividendes par date de détachement, splits ; data/fundamentals/<ISIN>.company.json) sert GET
                  /api/company?symbol=, l'outil MCP get_company, le champ `earnings` de get_analysis_pack (dernière surprise de BPA contre le consensus
                  tant qu'elle a moins de 90 jours, `shared/earnings.ts`, et prochain rapport ; la même surprise en pastille à côté de « Résultats »
                  dans la barre du haut, CompanyMenu.tsx, depuis le 5 déc. 2026 : la dérive après résultats, seul ingrédient stable de research/), et les événements des positions tenues au moniteur (peek : copie
                  gardée, relevé en arrière-plan sinon ; le jour d'un rapport, renew redemande la fiche pour le chiffre publié,
                  une à deux fois).
  trades/         journal-reader.ts : le compte réel lu sans session (journal et instantané `account-snapshot:live` des positions et de la valeur, pris chaque minute de session réelle et à sa fermeture, dans desk_pref des listes) pour `get_account`/`list_trades` avec `account: live` ;
                  exécutions relevées (execution-store.ts), rapprochement en trades (match-trades.ts, pur, testé), résumés avec décision et R,
                  trajet du prix d'un trade (price-path.ts), lu par Hermes avec get_trade
  voice/          conversation de vive voix avec Hermes (Cmd+E) : wyoming.ts (protocole des serveurs de parole, testé), voice.ts (Canary pour
                  les mots du trader, le profil `desk` de Hermes (Sonnet, `hermes/prompts/profiles/desk.md`) en flux avec le graphique à l'écran en message système : valeur, unité,
                  indicateurs, position, 120 bougies affichées au plus ; Pocket TTS, voix Charles, phrase par phrase ; conversation gardée
                  en mémoire seulement, 12 échanges, oubliée après 30 min, rien d'écrit), voice-routes.ts (POST /api/voice/turn : PCM
                  16 kHz en entrée, PCM de la voix en sortie au fil de l'eau, débit dans `x-audio-rate` ; 204 quand rien n'est entendu).
                  Une note de conversation (record_coaching_note, kind `conversation`, migration 041) n'est écrite que sur demande du trader, lue dans Analyse › Conversations.
  broker/         interface BrokerGateway, courtier simulé, connecteur IBKR (ibkr-gateway.ts + conversions pures testées)
  lab/            le Labo : Hermes trade seul en rejeu des bougies 1D réelles (40 valeurs américaines, `shared/lab-universe.ts`, depuis 2019 ; les outils refusent une valeur hors de cette liste), base
                  `data/desk-lab.db` (migration 033). harvest.ts récolte les bougies chez IBKR une fois (paginé, 1 req/s) ; ledger.ts (pur,
                  testé) exécute les ordres sur chaque bougie (entrée MKT à l'open, LMT/STP à leur prix ou à l'open au-delà ; stop avant objectif
                  sur la même bougie ; OCA) ; guard.ts (pur) applique `evaluateOrder` + liquidités (compte cash) ; player.ts tient l'horloge
                  d'un run : un tour = un envoi signé à la route Hermes `trader` (profil Hermes `trader` depuis le 2 déc. 2026 : outils chargés d'emblée, sa propre connexion MCP ; même modèle que le profil principal), Hermes agit par MCP et rend la main avec `lab_end_turn`
                  (réveil : n bougies, exécution, niveau ; 250 bougies au plus), puis le tour suivant tant que `playing` et sous `maxTurns`
                  (300 par défaut) ; un tour sans réponse en 15 min laisse le run `stuck`. lab-routes.ts (`/api/lab`), lab-store.ts.
                  Les outils MCP sont dans `mcp/lab-tools.ts` : lecture plafonnée à l'horloge (bougies 1D/1W, indicateurs, pivots, univers
                  criblé, trades, stats par setup et par version de stratégie), ordres (`lab_place_order`, change, cancel, close), stratégie
                  versionnée, notes, tracés (`lab_drawing`, liés à un bracket : effacés à sa clôture), `lab_end_turn`. Compétence Hermes
                  `flight-desk-trader`. Seconde passe (28 nov. 2026, migration 034) : frais IBKR (0,005 $/action, 1 $ min, 1 % max) et
                  glissement d'un tick (marché, stop déclenché) ; événements des sociétés relevés à la récolte via Eulerpool par ISIN
                  (`lab_company_event` : dividendes versés au compte à la date de détachement, pas d'entrée dans les 3 jours avant une
                  publication) ; plancher de liquidité (50 M$/jour sur 20 bougies) ; revue exigée par le moteur (10 trades clos ou −5 % de
                  NAV depuis la version : `lab_place_order` refuse tant qu'une note `review` ou une nouvelle version n'est pas écrite) ; run en
                  EUR ou USD (taux figés à la création), dernier jour (`end_time`) et stratégie reprise d'un autre run (`fromRun`) pour un
                  contre-test ; propositions pour le compte démo (`lab_proposal`, `lab_propose_trade` : version ≥ 60 trades clos et
                  drawdown ≤ 10 %, jamais un ordre : la page les ouvre dans le ticket, `onProposal` dans App.tsx) ; outil de lecture
                  `list_watchlists` (desk-tools) pour le job `flight-desk-trader-live` (15:00 Paris, jours ouvrés).
                  Troisième passe (12 déc. 2026, migration 040), la méthode d'un fonds : **recherche et validation** (`holdoutFrom`
                  2023-01-01 : un run de recherche s'arrête à sa veille, `end_time` forcé, migration comprise ; un run qui commence
                  après reprend une stratégie (`fromRun`), figée, ni `lab_write_strategy` ni `lab_backtest`, et chaque version ne joue
                  la validation qu'une fois, `source_json` remonté à l'auteur pour qu'une copie ne la rejoue pas ; seul un run de
                  validation propose au compte démo) ; **runs aveugles** (`blind`, blind.ts : alias T01 à T38, MARCHE, NASDAQ de
                  `BLIND_UNIVERSE`, mélange fixe ; prix ramenés à 100, volume à l'inverse ; dates décalées de 20 454 jours, deux cycles
                  de 28 ans du calendrier ; écrits à côté du réel dans `lab_bar` à chaque création, l'horloge bornée à son ère par
                  `eraOf`) ; **référence** SPY acheté et gardé (`benchmarkNav`, hors dividendes ; bêta et alpha dans `lab_get_stats`,
                  `versusBenchmark` de performance.ts) ; **portefeuille** (guard.ts : risque ouvert total ≤ `maxOpenRiskPct` 4 % de la
                  NAV, `openRisk` ; 2 valeurs d'un secteur au plus, secteurs dans lab-universe.ts) ; **backtest** (`lab_backtest`,
                  backtest.ts sur le ledger et les mêmes limites, règles en expressions de rule-expr.ts lues à la clôture, jusqu'à
                  l'horloge seulement ; hypothèse exigée, chaque essai gardé dans `lab_backtest` et compté, la table « Recherches de
                  Hermes » de la vue).
                  Hermes lance ses runs lui-même (16 déc. 2026, `lab_start_run`) : il en fixe le cadre (période, capital, plafond
                  de tours, aveugle, stratégie reprise), sous les limites du trader, un seul run joué à la fois ; sa compétence lui
                  fait lancer, après la revue finale d'un run, l'étape suivante (recherche aveugle depuis la version à retravailler,
                  validation d'une version candidate, ou rien).
  db/             ouverture SQLite et migrations SQL numérotées
web/src/
  Markdown.tsx    le Markdown de Hermes lu par le poste (verdict, niveaux en colonne, scénarios colorés, « Détail » replié) ; views.ts : les pages du poste
  analyses/       la bulle IA (AnalysesPanel.tsx) : HermesBubble, voyant rond fixe en bas à droite de l'écran sur la vue Graphique (verre sombre, lampe or dans les deux thèmes,
                  caducée qui respire pendant une analyse, pastille des réponses arrivées fenêtre fermée), ouvre HermesWindow, un Dialog non modal déplaçable gardé monté, à agrandir par le bouton de sa barre (960 px de large, toute la hauteur sous la barre du haut) (Échap ou ✕ le ferme,
                  la question tapée survit, le champ prend le focus à l'ouverture) sur la conversation de la valeur affichée ; use-chart-analyses.ts ;
                  AnalysisBanner : bandeau en haut de l'écran, sous la barre, à l'arrivée d'une réponse (ou d'un abandon), signé du caducée, tenu
                  jusqu'au clic, qui ramène sur le graphique de la valeur dans l'unité de temps de l'analyse, la bulle ouverte dessus (App.tsx, `banner`).
                  Onglet « IA » de la colonne de droite jusqu'au 1er déc. 2026 : une mise en page enregistrée avec `aside: analyses` retombe sur les listes
  App.tsx         état de l'écran : valeur, unité de temps, plan ; possède l'envoi (useOrderSubmission), d'où le verrou
                  Trois hooks sortis le 5 déc. 2026 : analyses/use-hermes-desk.ts (les analyses de la valeur, celle sur le graphique, la fenêtre et la bulle, les non-lus, le bandeau, les tracés cachés), shell/use-foot-notice.ts (ce que dit le pied de l'écran : ordre envoyé, exécution, alerte de prix, refus, éteint après 8 s), chart/use-snapshot.ts (la capture : prise, copiée, dite)
  use-engine.ts   chargement initial avec nouvel essai, flux du compte ; recharge la liste quand une position nouvelle arrive
  plan-levels.ts  style des niveaux entrée / stop / objectif, partagé graphique et ticket
  tokens.ts       couleurs du thème lues depuis le CSS, cssVar()
  theme.ts        thème sombre, clair ou système, gardé dans le navigateur ; le graphique se recrée à chaque changement
  incognito.ts    l'œil de la barre du haut, à côté de la roue, sur toutes les vues : tous les montants du poste floutés (sauf ceux du labo, simulés : `SimulatedAmounts` autour de la vue Labo, le `formatMoney` partagé dans ses phrases), pourcentages, prix et
                  quantités visibles ; gardé dans le navigateur. Un montant du DOM s'écrit par `<Money>` (Money.tsx, `span.money`, flouté par
                  `[data-incognito] .money` en CSS, couleur et longueur gardées) ; dans une phrase, un titre ou sur le canvas du graphique
                  (lignes du compte, outil de trade), où rien ne se floute, `formatMoney` du web rend « •••• » (celui de shared/ reste entier
                  pour le moteur) ; l'App se redessine au basculement, les lignes du compte et l'outil de trade aussi
  shell/          la coque du poste, sortie de la racine le 5 déc. 2026 : les portes (LoginGate, MantraGate et mantra.ts, GatewayScreen avec novnc.d.ts),
                  le compte (AccountSwitcher, AccountStrip), la colonne des vues (ViewNav, views.ts, anchor-nav), écrans et mise en page (layouts.ts,
                  layout-prefs.ts), Caution, Backdrop, Brand, fill-notice. La racine ne garde que le socle que tout importe : api, format, ui, tokens,
                  theme, language, incognito, Money, Markdown, plan-levels et les hooks use-*
  chart/          Chart.tsx compose des hooks : use-kline-chart, use-indicators, use-drawings (le look et les points d'un tracé enregistré dans drawing-look.ts, partagé avec le labo), use-plan-overlay, use-account-lines, use-delete-key ;
                  use-trade-fills.ts : les ordres de la valeur, tenue ou soldée (GET /api/trades/fills, un par ordre IBKR au prix moyen de ses
                  exécutions), en flèche au bord de la bougie au prix exact (achat à gauche, vente à droite) et en étiquettes `+25 @ 228,34`
                  empilées sous le plus bas ou au-dessus du plus haut (fill-marks.ts, pur, testé ; fill-mark-overlay.ts) ; masqués par le bouton
                  du pied de la barre de gauche (`fillsShown` des préférences de tracé) ;
                  account-lines.ts construit les lignes du compte (fonction pure, testée) ; indicator-catalog.ts liste les indicateurs et leurs
                  réglages ; custom-indicators.ts enregistre VWAP, ATR, ADR, RSI, EWO (Elliott Wave Oscillator, MM5 − MM35 de la clôture en histogramme, avec ses bandes à 60 % de l'extrême sur 100 barres, `shared/indicator-math.ts`), MFI (flux monétaire, RSI pondéré par le volume, niveaux 80/50/20), CMF (Chaikin Money Flow), DONCH (canal de Donchian sur le prix), VOLSTOP (lignes de stop à un multiple de l'ATR ou de l'ADR, au choix par un réglage à choix `choices` du catalogue, 1,5 par défaut), DISTHIGH (distance de la clôture au plus haut de N barres, en %), DO/WO/MO/YO (et PDO/PWO/PMO/PYO en tirets, à cocher, tracées depuis la première bougie de la période d'avant, là où l'ouverture a eu lieu, `openLineStart` de shared/indicator-math.ts ; sans figures klinecharts, pour que l'axe des prix suive les bougies seules, une ouverture lointaine sort de l'écran ; les étiquettes d'une même hauteur se posent côte à côte, 1er déc. 2026), le Fear & Greed crypto (catégorie Sentiment, série
                  d'alternative.me servie par /api/fear-greed, engine/src/sentiment/fear-greed.ts, une demande par heure ; aussi lu par Hermes via get_indicators FNG), volume profile dont les calculs vivent dans indicator-math.ts, et les fondamentaux P/E, P/S (5 déc. 2026, le ratio d'une valeur en forte croissance), FCF %, VE/EBITDA, croissance du CA sur douze mois, du trimestre sur un an (`REVQ`) et sur le trimestre précédent (`REVQQ`), marge brute du trimestre (`GM`, ligne grossIncome d'Eulerpool), marge d'exploitation, marge de cash-flow libre (`FCFM`), règle de 40 (`R40`, croissance plus marge FCF, ligne pointillée à 40) et actions (catégorie Fondamentaux, fundamentals.ts : une demande par valeur et par vie de page, un échec gardé une minute seulement et son motif écrit dans la légende de l'indicateur, valeur d'un trimestre tenue jusqu'au suivant, sauf le FCF % tracé en droites entre ses points trimestriels comme TradingView ; le P/E suit la clôture de chaque bougie quand le graphique cote dans la devise des comptes, sinon celui du trimestre)
                  (pur, testé) ; drawing-overlays.ts ajoute rectangle, flèche et règle (priceRange) ; ToolRail.tsx, la barre d'outils par familles, et à son pied (`mt-auto`) le style des bougies en volet, « log » et ↻ (réinitialiser la vue), venus de la barre du haut le 1er déc. 2026 ;
                  chart-prefs.ts garde unité, favoris, style, indicateurs et réglages de tracé, dans le moteur (use-remote-prefs.ts, /api/prefs) et en copie dans le navigateur
  watchlist/      WatchlistPanel.tsx (onglet « Listes » de la colonne de droite), use-watchlists.ts (listes, flux des cotations) ; la
                  liste principale s'ouvre sur « Positions en cours », tirées du compte, ni déplaçables ni retirables à la main : une
                  valeur n'en sort qu'à la clôture
  news/           NewsPanel.tsx (onglet « News » de la colonne de droite, avec le compte des non lues ; monté même caché pour sonner), similar-headlines.ts (reprises
                  d'une même news, pur, testé)
  topbar/         TopBar.tsx : recherche de valeurs, unités de temps (favoris épinglés), séance, catalogue et réglages d'indicateurs (famille Outils : la règle, armée dans la barre de gauche par rulerRef)
  ticket/         Ticket.tsx (fenêtre « Ordre », deux modes), SimpleOrder.tsx (ordre seul : marché, stop ou limite, SL et TP à cocher, sans limites), readiness.ts (fonction pure « l'ordre est-il prêt », testée), use-order-submission.ts
  trades/         TradesView.tsx : tableau des trades, rien ne s'ouvre sous une ligne, les trades en cours teintés ; use-trades.ts les recharge toutes les 15 s (Trades, Performance, Calendrier)
  limits/         vue Règles (LimitsView.tsx) : limites de risque en vigueur, changement avec motif, historique ; ObservationPanel.tsx : mois
                  d'observation et son bilan ; ProcessRules.tsx : règles de process (proposées par Hermes ou écrites par le trader, rappelées
                  dans le ticket, enfreintes relevées par Hermes)
  analysis/       onglet Analyse (AnalysisView.tsx), deux onglets : Performance (PerformanceView.tsx, une page en blocs avec une
                  rangée de repères collante : le compte aujourd'hui (AccountNow.tsx ; sous le cash total, le cash devise par devise quand le total en cache un (`cashByCurrency`, le `CashBalance` par devise des mises à jour de compte d'IBKR, la devise de base d'abord : des euros déposés sans conversion masquent une dette en dollars dont les intérêts courent) ; sous le levier, « Intérêts de l'emprunt » d'après l'`AccruedCash` d'IBKR : courus et pas encore prélevés, donc le mois écoulé compris jusqu'à son prélèvement vers le 3e jour ouvré (−55,47 € le 2 déc. 2026) ; à partir du 8, le mois à ce rythme sur le calendrier de New York, margin-interest.ts, testé), la période (calcul pur dans performance.ts :
                  résultat net, courbe cumulée en € ou en R, taux de réussite, profit factor, expectancy, drawdown, Sharpe sur le
                  capital actuel, par valeur ; comparé à la période d'avant de même durée), le calendrier (CalendarBlock dans
                  CalendarView.tsx, calcul pur dans calendar.ts : P&L net par jour de clôture à Paris, lundi à vendredi, totaux de la
                  semaine et du mois, cellules basses), les années fiscales (FiscalYears.tsx)), Hermes (HermesNotesView.tsx : ses
                  notes, la plus récente d'abord, dont son analyse de chaque semaine écrite d'après list_trades et
                  list_rules), Fortuneo et DeGiro (StatementsView.tsx, un courtier en prop : relevés importés par dépôt ou choix de fichiers, en tout, année par année, positions, ventes ; rien de IBKR n'y entre, rien n'en sort vers Hermes). Le calendrier avait son onglet ; réuni le 13 nov. avec la période. La calibration (Brier, tranches de
                  probabilité annoncée) est retirée le 13 nov. : le ticket ne demande plus de probabilité depuis le 11.
  settings/       SettingsView.tsx : connexion MCP de Hermes (adresse, port, jeton affiché une fois), routes (alertes, analyses, labo, bilan d'observation), historique du compte (FlexSettingsForm.tsx) ;
                  section Notifications (NotificationsSection, préférence `notifications` par use-remote-prefs, notification-prefs.ts) : une case, les résultats d'analyse envoyés ou non sur Discord
  voice/          la barre de son en haut du graphique (VoiceBar.tsx, Cmd+E l'ouvre et la ferme, la quitter coupe le micro) ; use-voice.ts :
                  micro par un AudioWorklet (`web/public/mic-worklet.js`, servi par le poste : sa CSP refuse les scripts blob), une phrase
                  envoyée à sa pause, la voix jouée au fil de l'eau, le micro sourd pendant que Hermes réfléchit et parle ; speech.ts (pur,
                  testé) : passage à 16 kHz et détection des phrases par l'énergie contre le bruit de la pièce (réglages en tête du fichier)
  lab/            vue Labo (LabView.tsx : récolte, runs et leur création avec devise, dernier jour, stratégie reprise et limites, Lire /
                  Pause / Un tour, revue exigée, chiffres et courbes du run (`shared/performance.ts`), trades, puis le journal de Hermes en trois onglets (LabJournal.tsx, 2 déc. 2026 : chaque tour dépliable sur les notes écrites pendant qu'il était ouvert et ce que son réveil a traversé ; la stratégie en vigueur, chaque version d'avant lisible ; revues et leçons à part, lues par `notes?kind=review,lesson` pour que les notes de tour ne les chassent pas), tours avec
                  le coût estimé (préférence `lab-turn-cost`), propositions pour le démo ouvertes dans le ticket ; CompareBlock.tsx : runs
                  côte à côte, NAV en base 100 ; LabChart.tsx : klinecharts sur les bougies du run jusqu'à l'horloge, tracés de Hermes et
                  ses exécutions ; use-lab.ts : sondage 3 s en lecture, 15 s sinon)
docs/             plan et décisions ; OPERATIONS.md (installation à la main, commandes, variables, passerelles, Flex), HERMES.md (câblage de Hermes),
                  architecture.svg (le schéma du README, celui du showcase redessiné en anglais)
gateway/          les deux IB Gateway (docker-compose.yml, .env, secrets/) ; la réelle sans identifiant, connectée depuis le poste
hermes/           le Hermes du projet : docker-compose.yml (réseau flight-desk 172.30.0.0/24, conteneur durci), config.yaml (graine), setup.sh (idempotent :
                  crée ou met à jour routes et tâches depuis prompts/ ; une route avec `profile:` et `model:` tourne sur un profil Hermes à part, créé
                  par clonage, réglé sur ce modèle et cet effort de raisonnement (`reasoning:`), et doté de sa propre connexion MCP au poste (`mcp_servers.flight-desk-<profil>` : adopter celle
                  du profil principal ne survit pas à un redémarrage du moteur, l'analyste a répondu sans aucun outil le 1er déc. 2026), et ses outils chargés d'emblée (`tools.tool_search.enabled: off` : la
                  recherche d'outils de Hermes coûtait trois appels sur neuf) : l'analyste tourne sur Claude Opus 5.5 en `high` (`xhigh` jusqu'au
                  1er déc. 2026 : ≈ 6 min et 28 k tokens de sortie par analyse Elliott, dont 330 s de raisonnement), profil `analyst`, URL `/p/analyst/webhooks/…`),
                  prompts/ (skills/, routes/*.md, jobs/*.md : tout ce que Hermes lit du projet)
research/         recherche hors du poste (5 déc. 2026) : prévoir le prix, Timestral parmi d'autres ingrédients de classement, sur les membres du
                  S&P 500 depuis 2016 (liste historique fja05680/sp500, partants compris). setup.sh (research/.venv : PyTorch CPU, Timestral,
                  transformers) ; fetch_bars.py (Alpaca, barres 1D ajustées), fetch_earnings.py (SEC EDGAR : BPA dilué trimestriel, jour du
                  8-K 2.02 ; SUE et réaction gardées 60 séances ; la SEC exige un contact dans le User-Agent, `SEC_CONTACT`), fetch_news.py et
                  sentiment.py (titres Alpaca, dont l'historique commence en mai 2026 ; ton FinBERT), timestral_forecasts.py (28M, 256 jours,
                  toutes les 5 séances), rank_test.py (IC, long-short par dixièmes et pondéré par rang, 5 pb par sens, combinaison apprise
                  sur les années d'avant). Données dans data/research.db, journaux et résultats dans data/research/. Verdict : rien de
                  négociable après frais ; SUE seul stable (IC +0,012 à 5 j, t 2,5, positif 10 ans sur 10, net +0,7 %/an), Timestral à 20 j
                  IC +0,012 (t 1,5, net +1 %/an), sentiment nul sur 7 mois, combinaisons sans gain hors échantillon
                  Voix (6 déc. 2026) : profil Hermes `voice` (route prompts/routes/flight-desk-voice.md : Haiku 5.5 sans raisonnement,
                  `homeassistant: yes`, `api_key_env: HERMES_API_KEY`). Son prompt est le SOUL.md du profil, écrit par setup.sh depuis
                  prompts/profiles/voice.md (la clé `agent.system_prompt` n'est pas lue par Hermes) : une phrase de 25 mots au plus, chiffres en
                  chiffres et unités en mots. Son API au format OpenAI est le miroir `/p/voice/v1` de l'écouteur api_server du profil principal
                  (port 8642 du conteneur, lié à 0.0.0.0 pour le conteneur Home Assistant du réseau flight-desk, jamais publié sur l'hôte) ; la
                  clé qu'il vérifie est `API_SERVER_KEY` du magasin de secrets du profil (`profiles/voice/.env`, écrit par `profile_env` de
                  setup.sh), la config du profil ne compte pas. Home Assistant Assist (Whisper et Piper en local, agent LiteLLM natif sur
                  http://flight-desk-hermes:8642/p/voice/v1) lui passe ce que ses propres phrases locales n'ont pas reconnu (voir
                  docker-home-server/CLAUDE.md). Outils : le poste par MCP (`request_analysis` lance une analyse par le même chemin que les
                  boutons, `askHermes` d'analysis/ask-hermes.ts ; mcp/chart-tools.ts dessine et pose des alertes hors analyse : `draw_on_chart`,
                  `erase_drawings`, `set_price_alert`, `remove_price_alert`, `list_price_alerts`, la page recharge sur les événements `drawings` et
                  `priceAlerts` du flux) et la maison par le serveur MCP de Home Assistant (`http://homeassistant:8123/api/mcp`, jeton
                  `HOMEASSISTANT_TOKEN` d'un utilisateur Home Assistant ordinaire ; ses scripts Couleur, Effet, Appli de la télé, Musique).
                  **Mode discret** (Réglages › « Mode discret pour Hermes », préférence `hermes` lue à chaque appel) : les outils du poste
                  livrent le compte en proportions (mcp/discreet.ts : pour cent du compte, R, poids des positions, résultats en pour cent de
                  l'entrée ; ni montant ni quantité ; montants masqués dans les alertes), les prix restent. Le moteur annonce chaque analyse
                  finie à `HOMEASSISTANT_WEBHOOK_URL` (monitor/home-assistant.ts : `message` à lire, `spoken`, biais), une automatisation la
                  fait lire par le téléphone. Un appel vocal coûte ≈ 87 k tokens d'entrée (outils chargés d'emblée), en cache après le premier.
setup.sh          installation complète et interactive, relançable ; enchaîne hermes/setup.sh puis npm run set-hermes (engine/src/set-hermes.ts)
desk              commandes du quotidien (status, start, stop, restart, logs, errors, update, dev, web, test, backup, gateway …, hermes …)
```

Un seul `package.json` à la racine, pas de workspaces : Node refuse d'exécuter du TypeScript situé sous `node_modules`, donc `shared/` est importé par chemin relatif.

## Règles

### TypeScript
- Syntaxe effaçable uniquement (`erasableSyntaxOnly`) : ni `enum`, ni `namespace`, ni propriétés de paramètres de constructeur. Un ensemble fini de valeurs = tableau `as const` + `z.enum(...)`, jamais une `string` libre.
- Imports relatifs avec l'extension `.ts`.
- `noUnusedLocals` et `noUnusedParameters` (5 déc. 2026) : un import, une variable ou un paramètre inutilisé est une erreur de typecheck.
- Un `export` existe parce qu'un autre fichier l'importe ; un nom qui ne sert qu'à son fichier n'est pas exporté (le relevé des exports
  orphelins reste lisible). Pas de code mort gardé « au cas où ».
- Linter : `npm run lint` (`.oxlintrc.json`, oxlint 1.96 + oxlint-tsgolint 7.0.2009, le moteur typé qui suit TypeScript 7 ; typescript-eslint
  ne le supporte pas, `< 6.1`). Règles gardées : `no-floating-promises` (un `void` dit qu'on ignore), `no-misused-promises`, `eqeqeq` (sauf
  `== null`), `switch-exhaustiveness-check` (un `default` compte), `consistent-type-imports`, `rules-of-hooks`, `preserve-caught-error`, les
  catégories correctness et suspicious. Éteintes avec raison dans la config : les règles du compilateur React (purity, refs, immutability,
  set-state-in-effect, nested components : faux positifs sur les render-props et les refs « dernière valeur »), `exhaustive-deps` (les
  dépendances sont choisies à la main, commentées), `no-unnecessary-type-assertion` (son auto-correction casse le typecheck sous TS 7 : ne
  jamais lancer `oxlint --fix` sur les règles typées). use-drawings.ts désactive `rules-of-hooks` en tête de fichier : ses effect events
  sont appelés par les callbacks de klinecharts, enregistrés depuis les effets. Zéro constat attendu hors tests ; les tests aussi.
- Couverture (unit + integration, `npm run -s test:coverage`) au 5 déc. 2026 : 78 % des lignes, 69,5 % des branches, aucun module de
  `shared/` sous 85 % de branches. Restent à 0 % les hooks qui pilotent klinecharts (use-drawings, use-indicators, use-kline-chart) : il
  faudrait un faux `init`/`dispose`, les figures, `registerLocale`, `document.fonts` et le DataLoader.
- Pas de formateur : le code n'est pas au format Prettier (lignes longues, des centaines au-delà de 240 colonnes). Ne jamais lancer
  `prettier` sur un fichier, il le réécrit entièrement (arrivé le 4 déc. 2026 sur LabView.tsx, repris de git).
- Couches : `shared/` n'importe ni `engine/` ni `web/` ; `engine/` n'importe `web/` que dans ses tests navigateur, par
  `engine/src/browser-fixtures.ts` (jamais `test-fixtures.ts`) ; `web/` n'importe pas `engine/` (`vite.config.ts` lit la config du moteur,
  seule exception). Une fixture de données commune aux deux côtés vit dans `shared/test-fixtures.ts` (airbusOrder).
- Arrêt du moteur (SIGTERM de systemd, Ctrl-C) : `session.close()` arrête le compte en cours comme avant un changement de compte
  (instantané du réel, timers, courtier, bases) sous 15 s, la session IBKR laissée ouverte pour le prochain démarrage ; avant le
  5 déc. 2026 le processus mourait net, en pleine écriture.
- Trois configurations : `tsconfig.json` (shared, sans types Node ni DOM), `engine/tsconfig.json`, `web/tsconfig.json`. Un import de plateforme dans `shared/` doit casser la vérification.
- Toute donnée qui entre (HTTP, IBKR, IA, webhook) est validée par un schéma zod à la frontière.

### Langue
- Le français est la source : tout texte lu par le trader (page, refus et avis du moteur, alertes et demandes à Hermes) est écrit en français dans le code, dans `t('…', { params })` là où il est lu, ou dans `msg('…')` quand il attend dans une table lue par `translated()`. Jamais de phrase assemblée par concaténation ni de `'s'` pour le pluriel : `{count}` et une entrée de `FR_PLURALS` (`shared/i18n.ts`), l'anglais dans `shared/i18n-en.ts` avec les mêmes `{noms}`. Une constante de module ne s'évalue qu'une fois : `msg()` à la déclaration, `t(NOM)` à l'usage.
- Une langue pour tout le poste : préférence `language` du moteur (`PUT /api/prefs/language`, `setLanguage` au démarrage et au changement), copie dans le navigateur (`web/src/language.ts`), la page redessinée par `key={language}`. Les nombres suivent `locale()` (`format()` de `shared/format.ts`, `Intl` dans les vues). Hermes reçoit la langue dans `get_analysis_request` et répond dans celle-ci (compétence `flight-desk-analyst` 1.6.0).
- Vocabulaire de trading, le même partout : Entrée / Stop / Objectif, Achat / Vente à découvert, Risque au stop, Gain à l'objectif, Confirmation de l'ordre, Ordre simple / Ordre bracket, P&L du jour, Réserve de marge, Watchlist, Performance (vue), Mesure (outil), Séance / Pré-marché / Après-bourse ; en anglais Entry / Stop / Target, Buy / Sell short, Risk at stop, Gain at target, Day P&L, Margin cushion, Working orders, Timeframe. Un mot français = un sens anglais : deux sens demandent deux textes français (« Actions en circulation » et « Nombre d’actions »).

### Ordres et argent

- Accès : le poste n'écoute que sur la machine (moteur 127.0.0.1:8650, interface de dev 127.0.0.1:5180) et s'ouvre par tunnel SSH. Toute
  l'API sauf `/api/session` demande une session (`settings/desk-auth.ts` : mot de passe posé au terminal, hash scrypt, cookie HttpOnly
  SameSite=Strict de 12 h, verrou d'une minute après 5 échecs ; « Se déconnecter » dans Réglages la ferme, `DELETE /api/session`,
  et `LoginGate` revient sur `SESSION_CLOSED`). En-têtes : CSP sans framing, nosniff, no-referrer. Fichiers du poste
  (bases, hash) en 600, dossier `data/` en 700.
- Comptes : un seul ouvert à la fois, chacun avec sa base (`data/desk-demo.db` démo, `data/desk-live.db` réel, `data/desk-sim.db` simulation ;
  les deux dernières reprennent à leur création tracés et liaison Hermes, pas les limites). La simulation (`AccountChoice` `sim`, menu des
  comptes) ouvre le courtier simulé avec exécutions (`FakeGateway({ fills, simulated })`) : son compte est `paper` avec `simulated: true`,
  ses ordres portent `paper` et passent les mêmes garde-fous, l'interface l'affiche « Simulation » ; pas de session IBKR à fermer. Pour
  basculer sans le mot de passe du poste (tests) : écrire `{"mode":"sim"}` (ou `paper`, `live`) dans `data/desk-account.json` puis
  `systemctl --user restart flight-desk` ; le moteur rouvre le compte choisi, le démo s'il ne s'ouvre pas. Les listes sont communes aux deux, dans leur propre base
  (`data/desk-lists.db`, `DESK_LISTS_PATH`, `createDesk(…, { lists })`), réunies une fois depuis les deux journaux
  (`db/gather-lists.ts`) : seules les positions diffèrent d'un compte à l'autre. Chaque base est liée au compte IBKR qui l'a ouverte la première fois
  (`db/journal-owner.ts`) : un autre compte est refusé avant toute lecture. Les exécutions IBKR sont filtrées sur le compte connecté
  et un relevé Flex d'un autre compte est refusé. Changement sans redémarrer (`main.ts`) : le compte cible est connecté et vérifié
  (IBKR doit l'annoncer réel ou démo comme demandé) avant que l'ancien ferme ; un échec laisse le poste où il était. La demande répond en 20 s au plus (`answerWithinMs`, sous les 100 s de Cloudflare, sinon 524) : au-delà, le compte s'ouvre en fond, la page attend sur `GET /api/session` (`switching`, `failure`) et tout autre compte reste choisissable (une connexion par compte, reprise si on le rechoisit, fermée à l'arrivée sinon). Au démarrage : réel, puis démo, puis simulation si le démo échoue ou se tait 20 s (IBKR coupé de ses serveurs) ; le moteur ne s'arrête plus faute de démo. Le réel exige le
  mot de passe du poste et une confirmation explicite (taper RÉEL, `confirmLive` dans la requête) ; le plafond par ordre
  (`DESK_MAX_ORDER_VALUE`) est facultatif. Si IBKR n'est pas connecté, sa fenêtre de connexion s'ouvre, et le passage est retenté toutes les 3 s jusqu'à l'ouverture de la session (la passerelle du réel, non connectée, refuse aussitôt, sans attendre le délai de 15 s ; celle du démo, qui se connecte seule, est attendue). Ligne rouge
  en haut de l'écran sur le réel.
- « Se déconnecter » (menu des comptes, `POST /api/account/logout`) ferme la session IBKR du compte ouvert : pour le démo,
  `STOP` au serveur de commandes d'IBC de sa passerelle (`broker/gateway-command.ts`, `IBKR_COMMAND_PORT` 7462, boucle
  locale), que Docker relance déconnectée ; pour le réel, `docker restart` de son conteneur, jamais `STOP` (`main.ts`) : coupée
  des serveurs IBKR (chaque matin vers 06:26, leur maintenance), la passerelle ne sait pas fermer son API et le `STOP` la
  laissait sur « Shutdown progress » sans fin (23 et 24 nov. 2026). Le moteur lâche sa connexion. Le poste reste sur ce
  compte sans courtier (envoi impossible) jusqu'à « Reconnecter » ou au choix d'un autre compte ; la passerelle démo se
  reconnecte seule à IBKR, le moteur ne la suit pas. « Reconnecter » un compte dont le courtier ne répond plus (passerelle
  bloquée après un redémarrage quotidien raté, ou coupée des serveurs IBKR) ferme d'abord la session ainsi, puis continue
  comme après une déconnexion : la fenêtre IB Gateway s'ouvre pour le réel, le démo se reconnecte seul
  (`account-session.ts`). Le chien de garde (`gateway-watchdog.ts`, dialogues « Restart in progress » et « Shutdown
  progress », 5 min sans fenêtre) redémarre un conteneur resté bloqué. Passer du réel au démo déconnecte la passerelle du
  réel : IBKR ne sert les données de marché qu'à une session par identifiant (erreur 162 sinon).
- Chien de garde de la passerelle réelle (`broker/gateway-watchdog.ts`, pur, testé ; `main.ts` toutes les 5 min quand `DESK_BROKER=ibkr`) : le redémarrage quotidien d'IB Gateway (09:00 pour la réelle, `LIVE_AUTO_RESTART_TIME`) exige une session authentifiée ; lancé pendant qu'elle se réauthentifie après la remise à zéro d'IBKR, il reste sur « Shutdown API… » (vu le 14 nov. 2026, sept heures). Le journal du conteneur (`docker logs --since 1h`, lignes IBC horodatées Europe/Paris) montre « Restart in progress » sans fenêtre depuis : au bout de 10 min, `docker restart` du conteneur (`IBKR_LIVE_CONTAINER`), une fois par blocage, dit au journal du moteur seulement (message Hermes retiré le 9 déc. 2026, comme « IBKR injoignable »). Jamais pendant la remise à zéro d'IBKR (06:25-07:45, Paris, `duringIbkrReset`) : la relance y bloquerait à son tour, il attend la fin.
- Connexion IBKR (dans la boîte du réel, ouverte par le menu du compte, `shell/AccountSwitcher.tsx`) : la fenêtre d'IB Gateway elle-même
  (noVNC, relayée par le moteur derrière la session, `broker/gateway-screen.ts`), recadrée sur ses fenêtres ; le trader y clique
  et tape. Un collage dans la fenêtre y est tapé touche par touche (son presse-papiers n'est pas celui du navigateur). La
  passerelle n'a qu'un clavier américain lu au démarrage de Java : seuls les caractères ASCII imprimables passent (ni accents
  ni €), un collage d'autres est refusé. Les majuscules collées partent avec Maj explicite (x11vnc ne l'ajoute pas pour une
  lettre) ; x11vnc ignore Verr. Maj venu du navigateur (`skip_lockkeys`, dans le compose de la passerelle).
- Aucune opération automatique : le moteur n'écrit chez IBKR que sur une action du trader (envoi confirmé dans le récapitulatif
  `ticket/OrderRecap.tsx`, modification, annulation). Hermes n'a aucun outil d'ordre sur le compte (démo ou réel). Ne jamais en ajouter.
  Seule exception, le Labo (`engine/src/lab/`, outils MCP `lab_*`) : un rejeu de l'historique réel sur un registre à part
  (`data/desk-lab.db`), où Hermes passe et gère ses propres ordres, exécutés contre les bougies gardées, sous les mêmes limites
  (`guardOrder` : `evaluateOrder` de `shared/risk.ts`, sans dérogation). Ce module ne lit du courtier que `follow` et `bars` pour la
  récolte, n'appelle jamais `BrokerGateway` en écriture ni `engine/src/trading/`.
- Un seul module passe des ordres : `engine/src/trading/`. Aucune route ni aucun autre module n'appelle le courtier en écriture.
  Bracket et ordre seul passent le même préambule (`guardOrder` : compte, valeur, pas de cotation, lien, positions
  listées) et le même envoi (`sendToBroker` : refus définitif, réponse perdue). La route `POST /api/orders`
  prend `AnyOrderRequest`, discriminé par `kind` (`bracket` par défaut, `simple`).
- Garde-fous du capital (`trading/order-guard.ts`, `marketRefusal` dans `shared/risk.ts`), refusés par le moteur quoi que tape ou glisse le trader
  (aucune annulation n'est refusée, à la demande : un stop qui protège une position, un objectif, une entrée partent comme demandé) :
  un stop ou un objectif que le marché
  déclencherait aussitôt ; un bracket incohérent ; à l'envoi, un stop déjà franchi ou une entrée stop du mauvais côté du cours ; un
  ordre seul qui ferme la position mais que le marché exécuterait aussitôt (stop du mauvais côté, limite à travers le cours :
  `EXIT_THROUGH_MARKET`, la sortie immédiate est l'ordre au marché). Un
  ordre au marché se mesure au dernier cours. Le stop d'un bracket dont l'entrée n'a rien exécuté est inactif chez IBKR : il ne
  compte pas comme protection.
- Les limites (risque par trade, part d'une valeur, perte du jour, trades du jour, réserve de marge) ne font qu'avertir, à la
  demande : mesurées et affichées dans le ticket, rappelées dans le récapitulatif, gardées avec l'ordre (`checks`, et
  `acknowledgedBreaches` = celles dépassées à l'envoi) ; aucune ne bloque un envoi ni un stop éloigné, au double non plus, mesure
  inconnue comprise. Le plafond par ordre (`maxOrderValue`) reste un refus.
- Un bracket contre la position tenue (vendeur sur un long, acheteur sur un short) est refusé des deux côtés (`againstPosition`
  dans `shared/orders.ts`, `AGAINST_POSITION` du moteur, blocage du ticket) : il retournerait la position sous son propre stop et
  objectif. Solder passe par l'ordre seul, au marché par défaut quand il ferme (`use-simple-order.ts`). Le ticket dit en tête
  ce qui est tenu. Issu de l'audit UI/UX du 12 nov.
- La boîte de l'outil et le ticket décrivent exactement le même ordre (audit du 23 nov. 2026) : même `sizing` (risque, ou
  nombre d'actions tapé ou figé par un déplacement, gardé avec le plan dans le stockage local, `PlanState`), en MKT risque
  et gain mesurés depuis le dernier cours comme le moteur, plus de mode « position détenue » sur la boîte (un stop au-delà
  de l'entrée est un plan incohérent, dit tel quel). Le type d'ordre du plan vit dans `App` ; le résumé de confirmation se
  referme si la quantité change ; changer le sens dans le ticket règle aussi l'ordre seul.
- La boîte de l'outil de trade est sur une couche fixe sous tous les autres tracés (`PLAN_LAYER = -1`, `fixedZLevel`) :
  klinecharts remonte au premier plan un tracé survolé, et la boîte, large comme le graphique, prenait alors les clics des
  lignes d'ordres (`ABOVE_PLAN = 1000`) et des tracés qui la croisent. Ce qui est dessiné au-dessus prend le clic.
- Arbre des objets (onglet « Objets » de la colonne de droite, `chart/ObjectsPanel.tsx`) : les tracés de la valeur à l'écran
  (`useDrawings().list`), masqués, verrouillés, nommés ou supprimés un à un (champs `name`, `hidden`, `locked` du tracé,
  migration 032), amenés à l'écran (`scrollToTimestamp`). Les actions passent par le pont `AnalysisBridge` du graphique.
  Jeux de tracés (`drawing_set`, `/api/drawing-sets`) : un seul jeu appliqué à la fois sur une valeur, le suivant retire les tracés du précédent
  (`chart_drawing.set_id`, migration 035 ; la page retire au rechargement les tracés que le moteur n'a plus) ; les tracés d'une valeur enregistrés sous un nom (avec son dernier
  cours), réappliqués comme nouveaux tracés sur une valeur, prix tels quels ou à l'échelle (`scale`), dates inchangées.
- Chez IBKR, annuler le stop ou l'objectif d'un bracket annule l'autre (leur groupe OCA part ensemble ; vérifié sur le démo) : les
  confirmations d'annulation et de fusion le disent.
- Une sortie ajoutée à une position qui a une seule sortie seule (hors paire) de l'autre rôle forme avec elle une paire OCA
  (`placeExitPair`, `ocaType` 2 : la jambe exécutée emporte l'autre ; exécutée en partie, elle la réduit d'autant). Tailles
  différentes : la paire prend la plus petite, le reste de la plus grande est posé seul au même prix (réf. `<id>:rest`),
  une tranche à part. Objectif 100 + stop 350 = paire 100/100 + stop seul 250 (SPCX, 23 nov. 2026). Vérifié sur le démo :
  l'OCA « réduire » d'IBKR est proportionnel, un objectif exécuté en entier annule tout le stop quelle que soit sa taille,
  d'où la tranche. `workingExits`/`exposureWithPair` (shared/orders.ts) comptent ce que les sorties vendraient, une paire
  une fois ; au-delà de la position, le ticket bloque et le moteur refuse. Les stops (ou objectifs) du poste au même prix
  se déplacent ensemble (`changeOrderPrice`). Une sortie partielle au marché réduit d'abord les sorties seules, les paires
  gardent leur taille tant que la position le permet.
- Le courtier est derrière l'interface `BrokerGateway` (implémentation IBKR + implémentation factice pour les tests).
- Chaque envoi porte un `clientOrderId` ; il devient l'`orderRef` du courtier et `BrokerGateway.placeBracket` doit être idempotent sur cette référence. Tant que le résultat d'un envoi est inconnu (réseau, 5xx), l'ordre et sa clé sont figés : on ne peut que renvoyer exactement le même ordre ou abandonner.
- Un ordre accepté par le courtier n'est jamais présenté comme refusé : seul l'appel au courtier est dans le `try`, l'écriture au journal ensuite produit au pire un avertissement.
- Un renvoi d'une décision déjà enregistrée ne repasse pas par les limites qui comptent les trades (jugées à la première soumission), mais repasse le marché (stop franchi, entrée stop dépassée, cours en temps réel), le plafond et la connexion : le prix a pu courir. Il est refusé sur l'autre compte (`mode` dans la requête), un autre jour que son premier envoi (IBKR ne liste que le jour), et pris pour envoyé si le journal tient une exécution de sa référence (`filledBy`, tous jours). Un refus définitif d'IBKR (`OrderRefused` : jambe morte, ou erreur sur ses numéros sans jambe vivante 2 s après) répond 409 `notPlaced` : la page lâche l'ordre ; tout autre refus d'un renvoi la laisse le garder.
- Pas de limite de levier ni de risque ouvert total (retirées à la demande : une position sans stop complet bloquait tout) ; l'historique les garde, relu sans elles (`isLimitKind`). Avant qu'IBKR ait listé les positions, aucun ordre ne part (`positions_unknown`).
- Les limites échouent fermées : une mesure ou une limite absente compte comme dépassée (avertissement).
- Mois d'observation (`trading/observation.ts`, panneau en tête de la vue Règles) : fenêtre démarrée (depuis le début du jour, heure de Paris) et arrêtée par le trader seul
  (`desk_setting` « observation », par compte). Les limites n'y bloquent rien, comme hors d'elle ; chaque contrôle reste gardé avec
  l'ordre. Le bilan se calcule de ce qui est gardé (ordres et leurs
  dépassements, risque par trade, stops déplacés ou annulés, trades, décisions manquantes, limites changées dans la fenêtre avec leurs motifs) ; à la fin, la route avec modèle de
  Hermes (« Bilan d'observation » dans Réglages) reçoit une seule demande de bilan (`observationRequest`), qu'il lit par `get_observation_report` et écrit en
  note de coaching avec les limites et règles qu'il fixerait. Les garde-fous du capital ci-dessus restent en vigueur.
- Les seuils en vigueur = valeurs par défaut du moteur (`config.ts`) recouvertes par le dernier changement de chaque limite (`risk_limit_change`, insertion seule, motif obligatoire). Le moteur les relit à chaque ordre. `FLOOR_LIMITS` liste les limites qui fixent un minimum (réserve de marge).
- Le pas de cotation dépend du prix (tranches IBKR `tickBands`, ex. Euronext) : `tickRule(instrument)` donne le pas d'un prix. Les prix sont arrondis à ce pas et refusés hors pas côté moteur.
- Une mesure inconnue voyage en `null` et redevient `NaN` à l'arrivée (`AccountWire`), pour que les limites échouent fermées des deux côtés.
- Par année fiscale (Performance, `yearlyReturns` dans `shared/performance.ts`, testé) : l'année civile, l'année fiscale en France, de la dernière clôture avant elle à sa dernière ; l'année d'ouverture part du dernier jour à 0 € (le premier dépôt compte parmi les dépôts) ; gain hors dépôts et retraits, dont la part « hors trading » (`other`) ; brute = gain ÷ (valeur de début + dépôts nets) ; TWR = rendements quotidiens enchaînés ; IRR = rendement pondéré par l'argent sur la période de l'année, non annualisé (`periodIrr`, bissection).
- Sur la période (Performance, `statsOf`, testé) : outre le résultat net et ses statistiques, les frais (commissions des trades fermés), la durée moyenne des gagnants et des perdants.
- Chiffres du compte (`balances`, `UNKNOWN_BALANCES`) : le résumé de compte IBKR (`TotalCashValue`, `BuyingPower`, `AvailableFunds`, `ExcessLiquidity`, `InitMarginReq`, `MaintMarginReq`) et le flux P&L (latent, réalisé du jour), en devise de base, NaN tant que non reçus ; affichés en tête de Performance (« État du compte chez IBKR »), indépendants de la période. La simulation en a de cohérents avec son capital.
- Positions : la liste que tient `@stoqey/ib` (`update.all`) se corrompt dès qu'une position passe à zéro (`splice(index)` sans longueur, toutes les suivantes partent) ; le moteur ne prend que sa première liste complète, puis applique les seuls changements signalés (`positionsAfter`, `broker/ibkr-mapping.ts`). Sans ça, des positions détenues disparaissaient du poste et des fausses alertes « attend sans position » sortaient.
- Positions et ordres en attente viennent du courtier, pour tous les clients (TWS, mobile, TradingView) : ordres relus toutes les 15 s et après chaque envoi, prix des positions par le flux P&L par position. Une position hors liste de suivi est suivie automatiquement. Ces ordres servent aussi au risque ouvert.
- `account.connected` dit si le courtier est joint, et si ses ordres ont été relus dans la minute. Hors connexion, aucun ordre ne part, renvoi compris (409) ; la page garde l'ordre au résultat inconnu jusqu'à la reconnexion.
- Un ordre au marché ou une entrée stop exige un dernier cours en temps réel reçu dans la minute (`QUOTE_FRESH_MS`, `quote-feed.ts`) : sinon 409 `no_price`. Un ordre au marché en attente de l'ouverture n'a pas de prix (`WorkingOrder.price` null) : listé quand même, annulable.
- Le moteur refuse d'annuler ou de déplacer un ordre tant que les positions ne sont pas relues (`positionsKnown`), d'annuler le stop ou l'objectif d'une entrée encore en attente, et de déplacer une entrée stop au-delà du cours. IBKR agissant seul sur un ordre du poste (refus tardif, stop annulé position ouverte, stop ramené à la position après une entrée exécutée en partie puis expirée) devient un avis (`account.notices`) affiché dans le bandeau rouge.
- Un trade passé hors du poste (TWS, mobile, TradingView) est relevé comme les autres, sans décision, et ne bloque aucun ordre. Un trade est désigné par son exécution d'ouverture.
- Le mode vient du courtier (`account.mode`). Le compte réel ne s'ouvre pas sans mot de passe du poste ; le plafond par ordre (`DESK_MAX_ORDER_VALUE`) reste facultatif, la taille étant bornée par les limites au double (`unwaivable`). Une session IBKR qui gère plusieurs comptes est refusée ; chaque jambe porte le compte (`account`), et les ordres lus sont filtrés sur lui. Le journal réel ne reprend pas les limites du démo.
- Toute requête refuse un `Host` ou une `Origin` qui n'est pas une adresse de la machine (`DESK_ALLOWED_HOSTS` pour en ajouter), quel que soit le chemin.
- Le moteur renvoie des codes (`PlanIssue`, `OFF_TICK`…) ; les phrases sont rédigées aux bords (`shared/copy.ts`, routes).
- Le poste n'annule ou ne modifie que ses propres ordres (`ownedByDesk`, même client API) : IBKR refuse les autres. Annulations et changements de prix passent par `trading/order-changes.ts` et sont journalisés dans `order_change`, avec l'éventuel refus du courtier.
- Un prix tapé dans le ticket ou une ligne d'ordre glissée sur le graphique reste un brouillon (`orderDrafts`, état d'App) : rien ne part chez le courtier avant « Appliquer ». Seules les lignes des ordres du poste sont déplaçables.
- Double-clic sur la ligne d'un stop ou d'un objectif du poste : prix et quantité (`chart/OrderEdit.tsx`, `PATCH /api/orders/:id` avec `{ price }` ou `{ qty }`, `changeOrderQty`), ou « Supprimer l'ordre » ; la croix au bout de la ligne d'un ordre du poste l'annule aussi. Une ligne de stop (ou d'objectif) du poste lâchée à 6 px ou moins d'une autre du même type les fusionne après confirmation (`MergeOrdersDialog.tsx`, `POST /api/orders/:id/merge`, `mergeOrders`) : la lâchée est annulée d'abord, puis l'autre prend sa quantité à son propre prix, jamais au-delà de la position ; la fenêtre prévient quand l'objectif lié, plus petit, annulerait le stop fusionné en s'exécutant (OCA). Toute suppression d'ordre (croix, fenêtre, « Annuler » des ordres en attente) passe par la même confirmation (`ticket/CancelOrderDialog.tsx` : l'ordre, le compte, les actions qu'un stop supprimé laisse sans protection). Une fenêtre ouverte dans une autre (confirmation dans la fenêtre d'ordre) ne ferme pas sa parente : `Dialog` ne réagit qu'à sa propre fermeture. La quantité d'un stop ou d'un objectif se change seule, jamais au-delà de la position (l'exécution en ouvrirait une inverse) ; une entrée ne se redimensionne pas. Règle IBKR mesurée sur le démo (2026-11-12) : le stop et l'objectif d'un bracket sont liés en OCA de type 3, et un ordre du groupe exécuté en entier réduit les autres de la même proportion, donc les annule ; un objectif partiel exécuté annule son stop, le reste de la position n'en a plus (même avec un groupe OCA indépendant de type 2 ou 3). La fenêtre le dit avant d'appliquer ; seule la découpe (objectif et son stop pour la partie, un stop séparé pour le reste) garde le reste couvert.
- Avant l'envoi, un récapitulatif demande une confirmation, qui ignore les clics de la première demi-seconde : un double clic ne peut pas envoyer d'ordre. L'ordre simple qui réduit la position tenue (stop, objectif, sortie) part au clic, sans récapitulatif.
- Ton compte aujourd'hui (Analyse) : le réalisé du jour calculé par le poste (`trades/day-trades.ts` : ventes et achats du jour rapprochés entre eux d'abord, premier entré premier sorti, puis la position d'avant séance à son coût moyen ; net des frais, chaque exécution à son cours de change ; `account.dayRealized`, recalculé seulement quand une exécution ou une commission s'ajoute), avec dessous le « Réalisé IBKR » (`reqPnL`, chaque vente valorisée au coût moyen de toute la position). Un aller-retour fait dans une position gardée depuis un achat plus cher les fait diverger : IBKR y réalise la perte de l'achat plus cher.
- Chaque exécution relevée (`gateway.executions()` toutes les 15 s) est poussée aux pages sur le flux live (`fill`, trades/fill-events.ts) et dite en bas de l'écran, stop en rouge : entrée, stop ou objectif d'un bracket du poste (côté de l'entrée, sinon le niveau le plus proche du prix), sinon le rôle que l'ordre avait en attente (`createRoleMemory`, ids vus dans les comptes), sinon achat ou vente. Une exécution de plus de dix minutes (moteur relancé) n'est pas dite. Rien ne part chez Hermes.
- Hermes lit et alerte, il ne passe jamais d'ordre. Les alertes partent en livraison directe (route `flight-desk`, sans modèle), signées HMAC V2, avec la clé de l'alerte en `X-Request-ID`. Pendant une coupure IBKR, seule la coupure est signalée : le reste reposerait sur des données figées.
- Hermes lit le poste par MCP (`mcp/`), sur une écoute distincte de l'API : les routes d'ordre n'y existent pas, et aucun outil MCP n'appelle le courtier en écriture. Ses seules écritures sont `trade_review` (un verdict par trade, insertion seule) et `coaching_note` (insertion seule). L'écoute est fermée sans jeton ; seul le hash du jeton est gardé, le jeton n'est montré qu'une fois. Une adresse ouverte à toutes les interfaces (`0.0.0.0`) est refusée.
- Hermes juge et coache. Les verdicts se lisent contre le stop et l'objectif de l'ordre (`VERDICT_COPY` : Plan suivi, Stop touché, Sortie anticipée, Stop non respecté, Gain chanceux ; les ids gardés) ; la compétence `flight-desk-coach` de Hermes (1.5, dans son volume) suit le poste actuel : ni thèse, ni invalidation, ni probabilité demandées, un trade passé hors du poste permis, aucune règle proposée qui les exige. Rien ne part chez Hermes pour chaque trade : il juge un trade quand on le lui demande, par MCP (`awaitsReview` dit lesquels sont à juger, `record_review` garde un verdict par trade). La route avec modèle ne sert qu'au bilan d'observation.
- Les passes périodiques du moteur (`every` dans `main.ts`) ne se chevauchent jamais et ne le font jamais tomber. Un envoi raté vers Hermes attend 5 min avant le suivant ; chaque envoi porte sa propre clé d'idempotence (`clé:seconde`).
- Le moteur tourne à l'heure de Paris (`process.env.TZ`, `main.ts`) : jours, clés d'alerte et dates données à Hermes sont parisiens quelle que soit la machine.
- Les dates sont stockées en UTC et la page les affiche dans la locale et le fuseau du navigateur (`dateFormat` de `web/src/format.ts`, jamais de `timeZone` ni de locale imposés) ; les jours de trading (calendrier, performance par jour, ouvertures DO/WO/MO) restent comptés à Paris.
- Tout code qui calcule une taille, un risque, un R ou qui transforme des exécutions en trades a un test.

### Données
- SQLite via `better-sqlite3`. Migrations = fichiers SQL numérotés appliqués selon `PRAGMA user_version`.
- `trade_decision` et `order_outcome` sont en insertion seule, garanti par des triggers SQL. La décision est écrite avant l'appel au courtier, sous forme de JSON canonique de l'ordre ; chaque tentative ajoute un résultat. Ajouter une colonne générée (`json_extract`) le jour où une requête en a besoin.
- Montants stockés dans la devise de base ; la conversion se fait à l'entrée des données IBKR (`fxRateToBase`).
- Les exécutions du jour (tous clients) sont relevées au démarrage puis toutes les 15 s, ce qui rattrape aussi une coupure dans la journée. `broker_execution` et `broker_commission` sont en insertion seule ; une exécution dont le taux de change n'est pas encore connu attend le relevé suivant.
- Les trades ne sont pas stockés : ils se recalculent depuis les exécutions et la position actuelle du courtier. Une position ouverte avant le premier relevé garde une entrée inconnue, jamais inventée. Un trade porte la décision du premier de ses ordres envoyé par le poste (`orderRef`), et son R se mesure au stop de cette décision.
- L'heure d'une exécution arrive en UTC (`20261103-09:54:31`) ou en heure locale avec fuseau (`20261103 10:54:31 MET`) selon la session de la passerelle : `executionTime` lit les deux.
- Tout flux IBKR passe par `resilient()` (`ibkr-gateway.ts`) : IBApiNext coupe un flux à sa première erreur (« Duplicate ticker id » au redémarrage de la passerelle) et le retire de son registre. Sans gestion d'erreur le moteur tombe ; un `retry` simple se réabonne dans le vide.
- Une requête IBKR qui bloque un écran a un délai maximal : une passerelle coupée des serveurs garde son port ouvert et ne répond plus.
- `getOpenOrders()` d'IBApiNext se termine avec son premier instantané : un ordre se confirme en relisant les ordres ouverts jusqu'à y voir le stop et l'objectif du bracket.
- Les envois d'ordres passent un par un (`placeBracket`) : deux envois simultanés recevraient le même numéro d'ordre, et un renvoi doublerait un premier envoi encore invisible.
- IBApiNext remet une erreur d'ordre (110, 202…) à toute requête qui porte le même numéro que l'ordre : les numéros d'ordre du poste partent de 10 000 000 (`ORDER_ID_FLOOR`), loin de ceux des requêtes. Une modification d'ordre garde son groupe OCA et son compte (`#resubmitted`) : relu après un redémarrage, un stop n'est rattaché à son objectif que par ce groupe.
- Un ordre au résultat inconnu survit au rechargement de la page (`localStorage`), sur son graphique et avec son plan, jusqu'au renvoi ou à l'abandon.
- Chaque copie de préférence porte un `etag` (son `updated_at`) que la page renvoie en `if-match` : 409 quand une autre page a écrit depuis. La page relit alors la copie du moteur et **rejoue par-dessus ses changements en attente** (gardés tels qu'ils ont été demandés, valeur ou fonction, jusqu'à l'écriture acceptée), puis renvoie : aucune page ne perd rien (une unité de temps choisie ici se pose sur les modèles enregistrés là). Les écritures d'une page sont sérialisées, chacune sous le tag rendu par la précédente. Elle relit aussi la copie du moteur en revenant au premier plan (5 déc. 2026 : d'abord « reprendre la copie du moteur », ce qui annulait le clic du trader quand une autre page avait écrit : impossible de changer d'unité de temps avec le téléphone ouvert à côté).
- Les réglages du graphique (unité, favoris, style, indicateurs, aimant, verrou) et la mise en page (colonne, liste ouverte, valeur affichée, retrouvée au rechargement : `shell/layout-prefs.ts`) sont gardés par le moteur (`desk_pref` dans la base des listes, `GET/PUT /api/prefs/:clé`, `use-remote-prefs.ts`), les mêmes depuis tout navigateur et toute origine, avec une copie dans le `localStorage` pour le premier affichage et quand le moteur est absent ; la copie du navigateur amorce le moteur la première fois. Le thème et la mise en page (`shell/layout-prefs.ts`) restent dans le navigateur : propres à l'écran. Les tracés et la liste de suivi vivent dans le moteur.
- Quand le courtier refuse les bougies (162, pas d'abonnement, session concurrente, passerelle coupée), le graphique reste vide avec la raison d'IBKR et un bouton Réessayer (« Chargement… » tant que la réponse n'est pas revenue). Pas de prix simulés en repli : les prix simulés ne se voient que dans la Simulation, choisie dans le menu des comptes. Sans bougies, pas de dernier prix : rien ne se pose ni ne s'envoie.
- La recherche de valeurs interroge IBKR (`reqMatchingSymbols`, actions EUR et USD ; un ISIN passe par `reqContractDetails` avec `secIdType` ISIN, une réponse par cotation en EUR ou USD sous sa place principale). Le poste trade en EUR, USD et HKD (`CURRENCIES`). Une action de Hong Kong garde son ticker (1810, Xiaomi) ; IBKR ne la route pas (SMART absent de ses places) : contrat, historique et ordres vont à sa place (SEHK). Elle se traite par lots (`Instrument.lotSize`, le `sizeIncrement` d'IBKR, 200 pour Xiaomi) : la taille au risque est arrondie au lot inférieur, et une quantité hors lot est refusée par le ticket, le moteur (`ODD_LOT` dans `guardOrder`) et le changement de quantité d'un stop ou d'un objectif. Le taux HKD vient du grand livre IBKR ; un compte qui n'a jamais tenu de HKD (le démo) le prend du dollar par l'arrimage (7,80). Une action cotée dans une autre devise (7203 à Tokyo) se suit sur le graphique seulement, sa devise après son ticker (`7203.JPY`, `foreignListing`), à sa place, une seule cotation par société ; aucun ordre (`chartOnly`), aucun taux (`fxRate` NaN). Une recherche qui ne trouve que des actions d'autres devises cherche aussi, une seconde plus tard (IBKR, une recherche par seconde), la première société par son nom : ses cotations en EUR, USD ou HKD, ADR compris. Les cotations d'IBKR qui ne se tradent pas (`CORPACT`, `VALUE`) sont écartées. Le poste nomme une valeur par son seul ticker : suivre une seconde cotation sous le même ticker est refusé.
- Le moteur suit chez le courtier (contrat, bougies, ordres) toutes les valeurs de toutes les listes, plus les positions ; au démarrage par lots de 20 (`TRACKED_AT_ONCE`), IBKR servant 50 requêtes d'historique à la fois. Une valeur qui ne figure plus dans aucune liste et n'a ni position ni ordre cesse d'être suivie. Seules certaines sont cotées en direct (`broker/quote-interest.ts`, `quoteOnly` de la passerelle), IBKR ne servant qu'environ 100 lignes de cotation par compte : les positions, les valeurs avec un ordre ou une alerte de prix en attente, et ce que montre chaque page ouverte (valeur du graphique et liste ouverte, passées dans la requête du flux en direct, `showList` côté page). Relu à l'ouverture et à la fermeture d'un flux, à chaque changement du compte et après chaque requête qui modifie (liste, alerte). Une ligne par valeur cotée, en type DELAYED : temps réel là où le compte est abonné. Les cotations partent vers le navigateur au plus une fois par seconde, sur le flux en direct. Chaque cotation porte la séance de son dernier échange (`Quote.session` : `regular`, `pre`, `post`, `overnight`), lue sur les heures régulières du contrat (`liquidHours` et fuseau des détails IBKR, `broker/trading-hours.ts`, redemandées quand un jour les dépasse) et l'horodatage du dernier échange (tick 45/88). Une action US a une seconde ligne de cotation sur la place `OVERNIGHT` d'IBKR (20 h à 3 h 50 New York, absente de SMART) : le plus récent des deux échanges fait la cotation.
- Secrets dans `.env` (ignoré par git).

### Design
- Le marché est en gris : bougies pleines, claires à la hausse, sombres à la baisse (creuses au choix dans le menu Style au pied de la barre de gauche). La couleur est réservée aux décisions et au risque.
- Design system complet dans `docs/DESIGN.md` (code couleur des écrans de vol Airbus) : primaire en encre pleine pour l'action décisive, accent cyan = le plan (pas de magenta ni de violet), secondaire en contour, gain / perte / prudence réservés, neutres d'un panneau d'avionique sur trois plans (`night` < `panel` < `raised` ; métal gris acier en sombre), logo horizon artificiel et nom au pochoir, voyants pour le compte et l'observation (`Brand.tsx`), trois teintes de données validées plus le blanc et le jaune de l'ECAM. Boutons et champs par les classes `btn-*` et `field`, jamais réécrits à la main.
- Graphique sans grille, dans les deux thèmes (à la demande) : l'axe des prix et les niveaux tracés suffisent.
- Audit UI/UX du graphique (12 nov.), traité : les panneaux d'indicateurs se remettent à l'échelle au redimensionnement en gardant
  leurs parts (`shareHeights`) et le ticket s'ancre sous la rangée des vues en empilé ; puce du stop de l'autre côté de sa ligne,
  côté du trade sur la puce d'entrée, montants non signés comme le ticket ; boutons des lignes nommés (« Solder », « Annuler »,
  « ↺ ») ; un seul vocabulaire Stop / Objectif (`LEVEL_COPY`) ; blocage d'envoi en avertissement avec son signe ; position sur
  marge dite au-delà de 100 % du capital ; Achat/Vente du graphique passent par le chemin annulable ; `raised` du thème clair un
  cran plus foncé, les champs sur `field` ; une ligne de compte hors de la plage visible laisse son étiquette au bord. Restent au
  plan : le recouvrement des étiquettes d'axe et une taille de texte propre au graphique.
- Audit UI/UX de l'écran de connexion (13 nov.), traité : champ de la plaque en bleu nuit dans les deux thèmes (le clair rendait
  la saisie invisible), filet du champ à 3:1, bouton jamais grisé (`required` sur le champ, `busy` garde l'envoi), mot de passe
  faux resélectionné, une seule ligne d'état sous le champ (faute / moteur ou session expirée / vérification / majuscules),
  rien d'affiché avant la réponse du moteur, fond à 30 images par seconde sans flou d'ombre et stable au redimensionnement.
- Les deux thèmes portent les mêmes couches, par tokens : graphique et pages au fond le plus profond (`night`), barres et fenêtres un cran au-dessus (`panel`), champs encore un cran (`raised`), colonne de droite un cran en dessous du graphique (`aside`) ; un sélecteur est une piste enfoncée (`track`) dont l'option choisie est une touche en relief (`selected`, `shadow-selected`) ; Achat et Vente en vert forêt et rouge brique (`good`, `critical`, blanc dessus), les couleurs vives restant aux courbes. Sombre : `#171b1f` / `#232930` / `#2d343b`, colonne `#1d2227`, touche `#39424b` au liseré blanc ; bougie baissière `#6b727d` (3,6:1). Une étiquette sur fond cyan prend `on-set`, sur le gris du dernier cours l'encre `night`.
- Thème clair (`:root[data-theme="light"]`, au choix dans Réglages) : le cockpit de jour. Bougies haussières blanches cerclées de noir, baissières noires, comme le TradingView du trader. Un gris-bleu brume (`#dae1e8`) pour le graphique et les pages : le blanc bleuté d'avant éblouissait, le gris neutre essayé ensuite était terne. Comme en sombre, les barres et fenêtres posées dessus un cran plus claires, les champs encore un cran ; encre noire, chaque couleur de texte à 5:1 au moins sur les trois fonds ; l'option choisie d'un sélecteur en graphite plein (`selected`/`on-selected`, valeurs d'avant en sombre) ; Achat et Vente en vert forêt et rouge brique. Les couleurs qui suivent le thème (contours des bougies, gris du volume et des niveaux) sont des tokens, jamais un hexadécimal écrit dans les réglages.
- Les teintes des séries (`series-1` cuivre, `series-2` jaune, `series-3` bleu ciel, `series-4` sarcelle, `series-5` blanc) restent distinctes des teintes réservées (cyan du plan, vert, ambre, rouge), pour qu'une moyenne mobile ne passe jamais pour un stop ou un objectif. Les tracés libres prennent `series-4`. Toute nouvelle palette passe le validateur dataviz sur `night`, paires toutes confondues.
- Cyan (`--color-set`) = le plan et la sélection : ligne et étiquette d'entrée, outil de position, focus, onglet actif, poignées d'un tracé sélectionné. Jamais pour des données (courbes et points des pages en `ink`), jamais décoratif. L'option active d'un sélecteur se distingue par son fond et ses filets, en texte normal.
- Statuts `good` / `warning` / `critical` réservés au risque, toujours accompagnés d'une icône et d'un mot. Le texte d'état utilise les variantes `*-ink`.
- Un texte ne prend jamais la couleur d'une série : la couleur va sur le trait ou le repère à côté.
- Un P&L est vert ou rouge avec son signe toujours écrit (bande du compte, lignes du graphique) : seule exception au code des statuts.
- Lignes du compte sur le graphique, informations minimales : position en trait plein gris au prix de revient avec son sens, sa quantité et son P&L (`▼ Vente 32 | +2 905 €`), ordres en pointillés à la couleur de leur rôle avec leur quantité (`SL 31`, `TP 31`, `Achat 5`), étiquettes alignées à droite contre l'échelle, au-dessus du plan et des tracés (`zLevel` haut : là où la boîte du plan les recouvre, clic, glisser et double clic vont à la ligne d'ordre, pas au plan). L'échelle des prix suit les bougies seules, comme TradingView : une ligne ou un plan loin du cours sort de l'écran plutôt que d'écraser les bougies ; Alt+R ou le bouton ↻ au pied de la barre de gauche remettent la vue (`resetView`) ; le bouton « log » au-dessus, ou Alt+L, passe en échelle logarithmique et en revient (la même préférence que le menu Style du graphique). Une ligne d'ordre du poste se saisit à ±5 px ; son double clic ouvre l'édition de l'ordre et rien d'autre : le double clic « réglages » d'un indicateur qui passerait dessous est ignoré (`onAccountLine`, use-indicators.ts).
- Police B612 partout ; `tabular-nums` pour les colonnes de chiffres.
- Pas de cartes ni d'ombres : les sections sont séparées par des filets `rule`. Seules les couches flottantes (fenêtres, menus) portent une ombre, pour se détacher du graphique.
- Le bouton d'envoi décrit l'action exacte ; la phrase au-dessus dit ce que le trader accepte de perdre.
- Un tracé ou l'outil de trade se sélectionne d'un clic (n'importe où dans sa boîte) et se supprime avec Retour arrière ou Suppr ; un clic à côté le laisse (pas Échap : klinecharts garderait sa sélection et un second clic ne la referait pas) ; une bulle en bas à droite dit quoi faire tant qu'il est sélectionné. Un indicateur se masque, se règle ou se retire avec les boutons de sa légende, visibles au survol de son volet ; un double-clic sur son volet ou sur sa ligne ouvre ses réglages. Le plan de trade se retire avec son bouton. Un clic droit sur le graphique ouvre un menu : une alerte de prix au prix cliqué (priceAt), puis deux balayages, retirer tous les indicateurs, effacer tous les tracés de la valeur (⌘Z les ramène). Les alertes en attente sont des lignes du compte (`kind: 'alert'`, ambre pointillé) : glissées elles se déplacent, un double-clic ouvre leur fenêtre (AlertEdit.tsx : niveau, message joint, déclenchement unique ou à chaque franchissement, suppression ; migrations 020 et 021). Une alerte qui se redéclenche reste en attente, sens inversé, pas avant rearm_at (REARM_MS, 15 min) ; chaque franchissement est gardé en copie déclenchée, envoyée à Hermes comme une alerte unique ; leur bouton « Retirer » les retire ; la page applique un changement avant la réponse du moteur (use-price-alerts.ts) ; atteintes, une bulle ambre le dit (`STREAM_EVENT.priceAlert`, flux `createPushFeed` partagé avec les exécutions).
- Outil de trade (`position-overlay.ts`, `use-plan-overlay.ts`) : sa boîte part de la dernière bougie et occupe la marge de droite, comme un outil de position posé sur la marge de TradingView, les bougies restant lisibles. Chaque niveau se tire par sa ligne (bande de saisie de 8 px, puce comprise) et bouge seul ; l'entrée, ou la boîte elle-même, emmène tout le plan ; aucun déplacement dans le temps. Les puces de chiffres (montants, R, écart en % puis en ATR de l'unité affichée et en ADR des barres journalières (`volatilityNow` de custom-indicators.ts) aux longueurs par défaut, actions) ne sortent qu'au survol, pendant un déplacement ou tant que le plan est sélectionné : les prix restent sur l'axe. Issu du retour « outil peu pratique » du 13 nov.
- Barres de volume : la teinte dit le type (sarcelle hausse forte, cuivre baisse forte, bleu ciel churn, gris faible et normal) ; le volume faible est creux et la légende écrit le type, pour ne jamais dépendre de la seule couleur. Sur les bougies, seuls le volume fort et le churn colorent.
- Taper une lettre sur le graphique ouvre la recherche de valeurs, un chiffre l'unité de temps (comme TradingView).
- Les vues (Graphique, Trades, Analyse, Règles) sont dans une colonne d'icônes à gauche (`shell/ViewNav.tsx`, rangée sous la barre sur téléphone) : la barre du haut garde sa place pour les outils du graphique ; les Réglages restent en haut (roue). Le champ de la valeur montre le ticker seul.
- Taille d'un trade : posée par le risque en % (ou un nombre d'actions tapé) ; déplacer ensuite l'entrée ou le stop de l'outil fige la quantité (`editPlan` dans `App.tsx`, passe en nombre d'actions) ; `usePlan.edit` prend aussi une fonction `(current) => next`, et `sizeByRisk`/`sizeByShares` l'utilisent : deux changements enchaînés (l'annulation du dialogue du plan remet le plan puis sa taille) partent chacun du plan en place, plus d'une copie périmée du rendu (bug du 5 déc. 2026 : le stop annulé restait abaissé) et c'est le risque affiché qui change ; un preset de risque redimensionne.
- Séance du graphique (`ChartPrefs.session`, sélecteur RTH / ETH de la barre) : régulière par défaut, étendue sur demande (nuit, pré-marché et après-bourse, `useRTH` 0 dans la requête des bougies, `session=extended` dans `/api/bars` et le flux). Les mises à jour en direct d'IBKR sont toujours de toutes les heures ; un future continu, une cryptomonnaie ou un métal montrent toutes les heures quoi qu'on choisisse. Suivis sur le graphique seulement (`chartOnly`, aucun ordre) : futures continus (`NQ1!`), indices (`SPX.IND`), cryptomonnaies au nom d'IBKR (`BTC.USD`, contrat CRYPTO sur le lieu que la liste nomme, ZEROHASHE pour un compte européen) et métaux au comptant (`XAUUSD`, `XAGUSD`, contrats CMDTY de Londres, bougies et cours au milieu de la fourchette). IBKR dit quel type de bougies un contrat prend quand on lui en demande un autre (« Expected what to show is AGGTRADES » pour la crypto européenne) : `historicalData` le retient par contrat et redemande. Les bougies journalières crypto d'IBKR suivent les jours ouvrés, le week-end replié dans le lundi. Capture du graphique (`chart/snapshot.ts`) : `getConvertPictureUrl` sous un bandeau valeur, unité, heure, montrée d'abord (SnapshotPreview.tsx, ouverte par Alt+S ou l'appareil photo de la barre du haut ; la CSP admet les images blob: pour elle), puis téléchargée ou copiée. Les détachements de dividende (D avec le montant) et les splits (S avec le rapport) marquent le pied des bougies (`chart/use-company-events.ts`, `event-mark-overlay.ts`) ; les rapports passés non, seul le prochain compte : la barre le dit (« Résultats dans 5 jours », « le 18 févr. », ambre à trois jours) et s'ouvre sur son détail (`topbar/CompanyMenu.tsx` : date, jours restants, BPA attendu, les quatre derniers rapports contre leur estimation, prochain détachement, profil) ; l'en-tête du ticket reprend le secteur et l'échéance. Le dernier échange hors des bougies affichées (pré-marché, après-bourse ou nuit, en séance régulière seulement) est tracé en pointillé avec son étiquette PRÉ / POST / NUIT sur l'axe des prix, en direct (`chart/session-line.ts`, `use-session-line.ts`), comme la ligne de pré-marché de TradingView. Les actions américaines cotent 23 h depuis le 6 déc. 2026 (nuit de 21:00 à 04:00 à New York) : IBKR passe la nuit par SMART comme le reste (son lieu OVERNIGHT ne les liste plus), sa séance se lit à l'heure (`broker/trading-hours.ts`, hors de 04:00–20:00 New York pour une action en dollars), et les horloges de la barre montrent la nuit. Un ordre limite « hors séance » (`outsideRth`, GTC ou DAY, sur SMART) y est actif la nuit aussi, de 21:00 à 20:00 New York (notes de version IBKR du 4 déc. 2026 ; vérifié le 7 déc. sur le compte démo, « Submitted » à 02:00 New York) ; aucun ordre au marché ne s'exécute la nuit, et l'heure « Early » de 20:00 à 21:00 (TIF EARLY, `includeEarly`, IBEOS et Blue Ocean seuls) n'est pas proposée.
- Séance d'une cotation (badge PRÉ, APRÈS) : lue sur les `liquidHours` d'IBKR pour une action, sur les `tradingHours` pour un
  future (`sessionHoursOf`, `trading-hours.ts`) : un future cote presque en continu (Globex 17:00 à 16:00 Central), ses
  heures liquides sont celles de Wall Street et le mettaient en pré-marché toute la matinée (23 nov. 2026).
- Logos des sociétés dans les listes : le moteur les cherche par ticker et place (`watchlist/logos.ts` : Parqet en SVG, FMP en PNG en secours, suffixe de place .PA, .AS, .DE…), les garde dans `data/logos/`, retient un ticker inconnu une semaine, et les sert sur `/api/logos/:symbol` avec une CSP qui interdit tout script ; la page ne parle jamais aux sources. Sans logo, les deux premières lettres du ticker.
- Boutons Achat et Vente en haut à gauche du graphique, au-dessus de la légende (comme TradingView) : ils ouvrent la fenêtre « Ordre » (`Dialog` non modale, déplaçable, gardée montée : ce qui y est tapé survit à sa fermeture ; un envoi au résultat inconnu la garde ouverte). Sans la case « Trade avec l'outil sur le graphique », c'est un ordre seul (Marché, Stop ou Limite, dans cet ordre ; stop et limite GTC, marché pour la journée ; pour un SL ou un TP ajouté après coup, une sortie partielle, une entrée) : son prix, le dernier cours au départ, se voit en ligne pointillée sur le graphique (`OrderPreview`, dessinée par `accountLines` comme la ligne qu'il deviendra : SL ou TP contre la position, entrée sinon ; aucune au marché), glissable par son étiquette, le formulaire suivant pendant le glissement. Un ordre qui ouvre une position prend en option un SL et un TP cochés (« Stop loss », « Take profit », partis à -2 % et +4 % du prix d'exécution, au dernier cours au marché), en lignes pointillées glissables aussi, envoyés comme jambes de bracket IBKR (`parentId`, actives une fois l'ordre exécuté) ; le moteur refuse des jambes sur un ordre qui ferme la position (`LEGS_ON_EXIT`) ou du mauvais côté. Pas de limites, pas de journal propre ; le moteur garde les garde-fous du compte, le plafond par ordre sauf pour réduire une position, refuse un stop déjà franchi, et exige un cours en temps réel pour un stop ou un marché. Cochée (`drawing.planShown`), l'outil de trade se pose sur le graphique et l'ordre devient un bracket : plan, taille, limites en avertissement, règles adoptées rappelées. Le ticket ne demande plus de thèse (à la demande) : la décision d'un trade du poste est son ordre, stop et objectif ; les anciennes gardent la leur. Confirmer un ordre ferme le récapitulatif et la fenêtre d'ordre ; le résultat s'affiche en bas de l'écran, un refus rouvre la fenêtre sur son motif, un envoi au résultat inconnu la garde ouverte. La barre de titre de la fenêtre reste fixe, le ticket défile dessous. L'outil de la barre de gauche coche la case sans ouvrir la fenêtre ; Retour arrière sur l'outil sélectionné la décoche sans fermer la fenêtre. Les raccourcis du graphique (Cmd+Z, Alt+R) ne s'effacent que devant une fenêtre modale (`dialog:modal`).
- Les tokens vivent dans `web/src/styles.css` (`@theme static`) ; le graphique les lit avec `readTokens()`. Palette des indicateurs validée avec le script dataviz sur le fond `night` de chaque thème.
- Les vues autres que le graphique ouvrent sur `ViewHeader` : un titre et à quoi sert la page en une phrase.

### Commentaires
- Ne pas commenter ce que le code dit déjà. Seule exception : une contrainte que le code ne peut pas exprimer (bug d'API tierce, comportement IBKR non évident).
