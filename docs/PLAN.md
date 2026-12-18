# Plan — Flight Desk

## Objectif

Un seul endroit pour analyser un graphique, décider, envoyer l'ordre à IBKR et apprendre de ses décisions :

1. Les exécutions arrivent seules : plus aucun prix tapé à la main.
2. La décision est l'ordre lui-même (plan, quantité, limites mesurées), figée à l'envoi. Le ticket ne demande plus de thèse (retirée à la demande) ; les décisions d'avant gardent la leur.
3. Le risque est contrôlé avant l'envoi, avec la NAV et la marge réelles.
4. L'IA juge le respect du plan et la calibration, pas l'issue d'un trade isolé.

Hors périmètre : la section Performances, qui reste dans `trading-journal`.

## Choix techniques

| Besoin | Choix | Écarté, et pourquoi |
|---|---|---|
| Langage | TypeScript partout | Kotlin/JVM : un troisième processus Java sur une machine de 7,5 Go où IB Gateway tourne déjà en Java, et le partage de code Kotlin perd son intérêt dès que le web est en React. Python : deux langages à maintenir, et le volume de données (quelques centaines de trades) ne justifie pas pandas |
| Exécution | Node 24 lance les `.ts` directement | Étape de build (tsc, tsx) inutile côté moteur |
| API IBKR | `@stoqey/ib` 1.6 (TWS API, `IBApiNext`) | `ib_async` (Python) : bonne bibliothèque, mais dernière version en décembre 2025, contre octobre 2026 pour `@stoqey/ib`. Client Portal Web API : sessions qui expirent, le problème qu'IBeam combattait |
| Connexion | IB Gateway + IBC en Docker | TWS graphique : inutile sur un serveur |
| Serveur | Fastify 5, processus séparé du web | Next.js : le rendu serveur n'apporte rien à une interface temps réel, et le rechargement à chaud recrée les modules, donc une deuxième connexion IBKR avec le même `clientId`, refusée par IBKR |
| Graphique | KLineChart 10 | TradingView Advanced Charts : licence sur dossier, pensée pour des sites publics. Lightweight Charts : ni indicateurs ni outils de dessin |
| Base | SQLite (`better-sqlite3`), SQL écrit à la main | ORM : dépendance de plus sans gain pour une base de cette taille. `node:sqlite` : encore expérimental |
| Validation | zod 4, schémas partagés moteur ↔ web | — |
| État serveur côté web | TanStack Query, invalidé par les événements SSE | — |
| Style | Tailwind CSS 4 | Même outil que trading-terminal |
| IA | Hermes, branché par un serveur MCP du moteur | `@anthropic-ai/sdk` dans le moteur : une clé de plus à gérer, alors que Hermes a déjà son modèle, Discord et la mémoire des conversations |
| Tests | Vitest + `app.inject()` | — |

Repli prévu : si `@stoqey/ib` échoue en P0 (ordres bracket, reconnexion, exécutions des autres clients), l'implémentation IBKR de `BrokerGateway` est remplacée par un petit service Python `ib_async`. Le reste du code ne change pas.

## Architecture

```
[mini-PC]
 ib-gateway (Docker, IBC, compte démo → 127.0.0.1:4002)
      │ TWS API
 engine (Node, systemd)
   broker/     BrokerGateway ← IbkrGateway | FakeGateway (tests)
   market/     bougies historiques (cache SQLite) + temps réel → SSE
   trading/    ticket → RiskEngine → ordre bracket          (seul module qui écrit chez le courtier)
   trades/     ExecutionMatcher : exécutions → trades + jambes
   decisions/  trade_decision (insertion seule), calibration
   risk/       RiskMonitor continu → webhook Hermes → Discord
 web (React, servi par engine) : graphique KLineChart, ticket, trades, calibration, réglages
   mcp/        serveur MCP pour Hermes : lecture du poste, écriture des seuls verdicts et notes (aucun ordre sur le compte)
   lab/        Labo : rejeu des bougies 1D réelles sur un registre à part, où Hermes trade seul (outils lab_*)
      │ MCP (HTTP, jeton)          ▲ webhook « trade à classer »
 [hermes-agent] calibration, classement des trades, coaching, Discord
```

Le moteur se connecte avec le « Master API client ID » : il reçoit aussi les ordres passés depuis TradingView ou TWS, donc le registre reste complet.

## Phases

Chaque phase est utile seule et a un critère d'abandon fixé d'avance.

### P0 — Essais (aucun code produit)

À faire par toi :
- [x] Activer le compte démo IBKR (Paper Trading Account).
- [x] Créer un second identifiant dédié à l'API (actif le 4 nov.). IBKR n'autorise qu'une session par identifiant : sans lui, une connexion depuis le mobile ou le portail éjecte la passerelle.
- [ ] Passer la passerelle sur cet identifiant : son compte démo, ses propres abonnements de cotations (ils sont par identifiant), puis `TWS_USERID` et `secrets/tws_password` de la pile `ib-gateway`. Le 4 nov. elle tournait encore sur l'identifiant principal : une connexion au portail a coupé les cotations à 9 h 25.
- [x] Activer le partage des abonnements de cotations avec le compte démo.
- [ ] Indiquer les marchés tradés (US, Europe…) pour vérifier les abonnements.

À faire par Claude :
- [x] Moteur avec courtier simulé, risque partagé testé, graphique KLineChart (indicateurs, dessins, outil de position déplaçable), ticket avec décision et limites. Testé au navigateur (bureau et téléphone).
- [x] Audit d'architecture indépendant et correction de ses 38 points : envoi idempotent, verrou pendant l'envoi, accord par limite, limites qui échouent fermées, pas de cotation, décisions enregistrées en insertion seule (avance sur P3), module `trading/`, flux du compte séparé, tracés par valeur.
- [x] Second audit corrigé : clé d'envoi figée tant que le résultat est inconnu, ordre accepté jamais annoncé refusé, perte du jour comptant le risque du trade, contrôle d'origine des requêtes, envoi possible en HTTP sur le réseau local, évaluation du risque unique dans `shared/risk.ts`.
- [x] Sélection d'un indicateur ou d'un tracé et suppression avec Retour arrière.
- [x] Troisième audit corrigé (contrôle d'origine sur tous les chemins, sortie du build fixe, accord lié à l'ordre, environnement validé, envoi possédé par App, graphique en hooks, readiness testée).
- [x] Pile `ib-gateway/` dans `docker-home-server` (démo, port local, mot de passe en fichier secret) : connectée au compte démo.
- [x] `IbkrGateway` : contrats et pas de cotation par tranche, compte (NAV, P&L du jour, marge, taux de change), risque ouvert depuis les positions et leurs stops, bougies historiques, ordres bracket idempotents par `orderRef`.
- [ ] Cotations, vérifiées le 4 nov. avec l'identifiant API : US en temps réel (cotations et historique). Europe : cotations SMART en temps réel (une autre place qu'Euronext), mais pas d'abonnement Euronext (erreur 354 sur SBF), donc un historique en retard de 15 min, bougie en cours comprise. Reste à prendre l'abonnement Euronext ou à vivre avec ce retard.
- [x] Ordre bracket testé de bout en bout sur le compte démo (3 nov.) : suite `test:paper` et parcours réel dans l'interface. Elle a révélé une confirmation d'ordre qui n'arrivait jamais (chaque envoi finissait en « pas de confirmation »), des envois simultanés qui pouvaient doubler un ordre, une page vide en production (`#fff` minifié) et une clé figée perdue au rechargement. Tous corrigés.
- [x] Exécution réelle d'un bracket (3 nov., 1 TTE au marché) : entrée exécutée en moins d'une seconde, objectif actif, stop tenu par IBKR jusqu'au déclenchement, sortie au marché. Les exécutions d'un client API sont visibles des autres clients (`reqExecutions`), avec leur `orderRef`. Le prix de revient d'IBKR inclut les commissions. Reste à voir : une exécution passée depuis TWS, le mobile ou TradingView.
- [ ] Stabilité de la passerelle sur 5 jours. Le 3 nov., la passerelle est restée bloquée après son redémarrage quotidien (plus aucune connexion aux serveurs IBKR, port API toujours ouvert) et le moteur est tombé à la reconnexion. Corrigé : contrôle de santé sur les connexions aux serveurs avec relance par autoheal, flux IBKR qui se réabonnent après une erreur, délai maximal sur l'historique. Essai de 5 jours relancé le 3 nov. Point du 7 nov. : le redémarrage de 6 h 30 bloque encore la passerelle (4, 5 et 6 nov.), autoheal la relance chaque fois en 3 à 12 min et le moteur se reconnecte seul, bien avant l'ouverture. Aucune intervention à la main : le critère d'arrêt n'est pas atteint. Fin de l'essai le 8 nov. Cause trouvée le 13 nov. : IBKR réinitialise ses serveurs Europe de 06:25 à 07:45 CET, le redémarrage de 6 h 30 tombait dedans (journaux : « Connecting to server… » à 06:26, « Restart in progress » à 06:30, authentification en échec). Redémarrage déplacé à 8 h sur les deux passerelles ; la réel bloquée, sans autoheal, se relance depuis « Reconnecter » dans le menu du compte.

Critère d'arrêt : la passerelle ne tient pas 5 jours d'affilée sans intervention → on revient à Flex, sans envoi d'ordres.

### P1 — Connexion et saisie automatique

- [x] État de la connexion IBKR (`account.connected`) : bandeau « IBKR déconnecté » ou « Moteur injoignable », nouvel envoi refusé hors connexion, renvoi d'un ordre au résultat inconnu toujours permis. Vérifié en redémarrant la passerelle.
- [x] Exécutions et commissions de tous les clients, relevées au démarrage puis toutes les 15 s (rattrapage de la journée compris) ; tables `broker_execution` (dédupliquée sur `execId`) et `broker_commission`, en insertion seule. Vérifié sur l'exécution réelle TTE : P&L −5,99 €, comme IBKR.
- [x] Rapprochement (`matchTrades`) : un trade s'ouvre quand la position quitte 0 et se clôture à son retour. Jambes partielles, passage direct de long à short, actions en USD, position ouverte avant le relevé. Pas de table `trade` : recalculé à la demande.
- [x] Vue Trades : entrée, sortie, P&L net, R mesuré au stop de la décision, thèse.
- [x] Valeur du compte jour par jour (table `account_day`) par le Flex Web Service d'IBKR : requête et jeton saisis dans Réglages, relevé toutes les 6 h. Sert au rendement réel, au drawdown et au Sharpe de la vue Performance. Reste à le brancher sur le compte (jeton et requête à créer dans le Client Portal).
- [ ] Flex en filet quotidien, seulement si une coupure plus longue qu'une journée se produit.
- Pas d'import des trades de `trading-journal` (décidé le 3 nov.) : l'historique du poste part de zéro.

Critère : 100 % des trades IBKR présents sans prix tapé ; abandon si plus de 20 % demandent une correction manuelle.

### P2 — Graphique

- `/api/market/bars` (cache SQLite) et flux temps réel par SSE.
- [x] Unités de temps de 1 minute à 1 mois (14 unités), favorites épinglées, saisie au clavier sur le graphique.
- [x] Barre du haut façon TradingView : recherche de valeurs chez IBKR avec ajout à la liste de suivi, style du graphique, catalogue d'indicateurs par familles avec réglages (paramètres, couleurs validées, épaisseur), légendes avec masquer, régler, retirer.
- [x] Indicateurs ajoutés : barres de volume (Leviathan), VWAP de séance, ATR, ADR % (sur bougies journalières en intraday), ouvertures DO/WO/MO/YO, RSI façon TradingView (zone 30-70, moyenne), SAR, KDJ, CCI, %R, ROC, AO, DMI, OBV.
- [x] Barre d'outils latérale par familles avec menus : lignes, canaux et Fibonacci, rectangle et mesure, notes avec texte ; aimant, verrou, masquage, effacement confirmé.
- [x] Listes de suivi nommées dans le moteur, onglet « Listes » : cours et variation du jour en direct, ajout depuis la recherche, retrait, réordonnancement ; une valeur hors de toute liste cesse d'être suivie.
- [x] Volets d'indicateurs à hauteur proportionnelle au graphique, réordonnés par les flèches de leur légende ; lignes d'un indicateur masquables une à une (moyenne du RSI). Outils position longue et position courte dans la barre de gauche.
- [x] Thème clair au choix dans Réglages, d'après le graphique TradingView du trader ; Calibration autour d'un diagramme de fiabilité et d'une jauge du score de Brier.
- [x] Quand IBKR refuse les bougies, graphique vide avec la raison et Réessayer (le repli sur des prix simulés est retiré). Simulation choisie dans le menu des comptes : courtier simulé avec exécutions, journal à part.
- [x] Tracés sauvegardés par valeur dans le moteur (`chart_drawing`) : ils reviennent après un rechargement et sur le téléphone.
- Outil de position : R et taille affichés en direct à partir de la NAV réelle.
- [x] Positions ouvertes et ordres en attente tracés sur le graphique : position au prix de revient avec P&L en direct, stop, objectif et entrée de tous les clients IBKR ; positions en tête de la liste des valeurs.

TradingView reste l'outil d'exploration ; le poste sert à décider et exécuter.

### P3 — Ticket d'ordre et contrôle avant envoi

- [x] Ticket prérempli par l'outil de position : type d'ordre, entrée, stop, take profit, quantité calculée depuis le risque en % de la NAV.
- [x] Champs de décision : la thèse, la probabilité et l'invalidation, demandées au début, ne le sont plus (retirées à la demande) ; les décisions d'avant les gardent. Ce qui est envoyé est enregistré, non modifiable.
- [x] Limites : taille en % de la NAV, risque jusqu'au stop, perte du jour, nombre de trades par jour, réserve de marge (plancher, mesurée avant l'ordre faute de simulation de marge IBKR). Le levier et le risque ouvert total, d'abord parmi elles, sont retirés : ils bloquaient tout ordre dès qu'une position n'avait pas de stop complet.
- [x] Seuils modifiables dans la vue Limites, avec un motif obligatoire ; chaque changement est journalisé (`risk_limit_change`) et vaut dès l'ordre suivant.
- Perte du jour en R : abandonnée (3 nov.). La taille de 1 R varie d'un trade à l'autre (0,5 à 2 % du capital) ; la perte du jour reste mesurée en % du capital, qui protège l'argent quelle que soit la taille des trades.
- [x] Dépassement : avertissement seul (l'accord à cocher et le blocage au double sont retirés à la demande), les limites dépassées figées avec l'ordre.
- [x] Ordre bracket (parent + stop + take profit liés), `orderRef` = identifiant du trade contre les doublons.
- [x] Récapitulatif avant envoi, confirmation qui ignore un double clic.
- [x] Annulation et changement de prix des ordres en attente du poste, depuis le ticket ; ordres passés ailleurs affichés en lecture seule (IBKR ne laisse un client changer que ses ordres). Chaque demande est journalisée (`order_change`), réponse du courtier comprise. Vérifié sur le compte démo.
- [x] Arrêt d'urgence : coupe tout nouvel envoi et annule les entrées en attente du poste ; les stops des positions restent. Survit au redémarrage du moteur (`trading_halt`).
- [x] Déplacer un ordre du poste en faisant glisser sa ligne sur le graphique : le nouveau prix reste un brouillon dans le ticket jusqu'à « Appliquer ». Les ordres passés ailleurs ne bougent pas.

### P4 — Surveillance et alertes Hermes

- [x] Surveillance toutes les 30 s, ordres passés hors du poste compris (`monitor/`).
- [x] Alertes sur Discord par la route Hermes `flight-desk`, en livraison directe (sans modèle), signées HMAC V2 : position sans stop ou stop partiel, réserve de marge basse, perte du jour atteinte, trade sans décision, IBKR injoignable depuis plus de 2 min. Une alerte part une fois, puis au plus une fois par jour tant qu'elle tient ; chaque envoi est journalisé (`alert`). Vérifié le 3 nov. : DE et AVGO sans stop, trade TTE sans décision.
- [x] Résumé de fin de séance à 22 h 15 les jours de semaine.
- [x] Réseau : webhook Hermes publié sur `127.0.0.1:8644` (pile `hermes-agent`), secret de la route dans le `.env` du poste.
- [x] Ordre seul : au marché, stop ou limite, avec stop loss et take profit à cocher, envoyés en jambes de bracket IBKR.
- [x] Thèse a posteriori pour un trade sans décision, marquée « tardive », écrite une fois (`late_decision`) depuis la vue Trades. Un trade qui n'a pas la sienne ne bloque plus les ordres (règle retirée à la demande). Thèse tardive retirée à son tour le 13 novembre 2026 : un trade passé ailleurs est listé sans thèse, rien n'est demandé ; table supprimée (migration 018).

Critère d'abandon : une alerte qui agace sans jamais faire réduire une position.

### P5 — Calibration et respect du plan

Partage des rôles : le moteur calcule les chiffres, Hermes juge et coache.

- [x] ~~Page calibration~~ (retirée le 13 nov. 2026, le ticket ne demandant plus de probabilité), calculée par le moteur sans modèle : score de Brier, courbe par tranche de probabilité, espérance annoncée contre R réalisé. Les thèses tardives en sont exclues : leur probabilité connaît une partie du résultat. Depuis que le ticket ne demande plus de probabilité, seules les décisions d'avant comptent.
- [x] Serveur MCP du moteur sur une écoute à part, réglée dans la vue Réglages (activation, adresse, port, jeton) : outils de lecture (trades, décisions, trajet du prix, calibration, compte, alertes) et deux écritures en insertion seule (`trade_review`, `coaching_note`). Les routes d'ordre n'existent pas sur cette écoute.
- [x] Webhook « trade à classer » vers une route Hermes avec modèle, à chaque trade clôturé avec sa décision ; relance un jour plus tard tant qu'il n'est pas classé.
- [x] Classement par Hermes à partir de la thèse, de l'invalidation, du trajet du prix et de la sortie : plan suivi, sortie avant l'invalidation, invalidation ignorée, thèse fausse, gain chanceux. Affiché dans la vue Trades. Hermes juge aussi la thèse elle-même (vérifiable ou vague, invalidation observable ou non).
- [ ] Revue hebdomadaire : tâche planifiée de Hermes, enregistrée comme note et envoyée sur Discord.
- [x] Compétence `flight-desk-coach` dans Hermes : juger le respect du plan, jamais l'issue d'un trade isolé.
- [x] Règles de process : Hermes en propose quand une erreur revient (outil `propose_rule`), le trader les adopte ou non, en écrit lui-même ; les règles adoptées sont rappelées dans le ticket, et chaque verdict dit celles que le trade a enfreintes. Revue hebdomadaire : respect de chaque règle, retrait de celles qui ne servent plus.
- [x] Volets d'indicateurs repliables, fractales de Williams.
- [x] Analyse : Performance (indicateurs de trading-journal) et Calendrier du P&L par jour.
- [x] Historique de la valeur du compte par le Flex Web Service d'IBKR : rendement réel, Sharpe sur la valeur de chaque jour plutôt que sur le capital actuel.
- [x] Branchement de Hermes : serveur `flight-desk` dans sa configuration (jeton dans son `.env`), route `flight-desk-coach`, essai complet sur un trade réel (TTE, classé le 4 nov.).

### P6 — Labo des sorties

- [x] Gain et perte maximaux pendant chaque trade (MFE / MAE), à partir des bougies IBKR, en R du risque prévu.
- [x] Simulation de règles de sortie fixes (objectifs à 1, 2 et 3 R avec le stop prévu, rejoués au-delà de la vraie sortie) comparées aux sorties réelles. Vue « Sorties », outil MCP `get_exit_lab` pour Hermes.
- [ ] Graphique : étiquettes de l'axe des prix qui se recouvrent (position sur un repère de l'axe, réticule sur une étiquette, entrée du plan sur le dernier cours) : masquer le repère sous une étiquette, empiler les étiquettes au même y. Relevé par l'audit UI/UX du 12 nov. ; le reste de l'audit est traité.
- [ ] Graphique : texte à 11 px partout (bougies, étiquettes, puces) ; un jeton 12 px propre au graphique demande de revoir chaque étiquette. Même audit.
- [ ] D'autres règles quand l'historique le justifiera : stop suiveur, sortie au temps, sortie partielle.

### P7 — Labo : Hermes trade seul, en rejeu

Décidé le 27 nov. 2026 : Hermes part de 10 000 €, trade seul sur l'histoire réelle (bougies 1D IBKR, 2019 → aujourd'hui, 40 valeurs
américaines liquides, États-Unis seulement depuis le 28 nov.), sous les limites du poste (inviolables, fixées par le trader), tient son journal, pose ses tracés, écrit et révise sa
stratégie d'après ses statistiques, et choisit quand il est réveillé (plafond 300 tours par run, un tour = un appel au modèle). Registre à
part (`data/desk-lab.db`), jamais le courtier : l'interdiction d'outil d'ordre reste entière pour le démo et le réel.

- [x] Récolte des bougies 1D chez IBKR, une fois par valeur, reprenable ; univers dans `shared/lab-universe.ts`.
- [x] Registre pur (exécutions sur OHLC, stop avant objectif, OCA, cash sans marge) et garde (`evaluateOrder` + liquidités).
- [x] Lecteur : tours, réveil choisi par Hermes (bougies, exécution, niveau), plafond, délai de 15 min → `stuck`, reprise au redémarrage.
- [x] Outils MCP `lab_*`, route Hermes `trader` dans les réglages, compétence `flight-desk-trader`.
- [x] Vue Labo : récolte, runs, Lire / Pause / Un tour, chiffres et courbes, graphique avec tracés et exécutions, trades, stratégie, notes, tours.
- [x] Seconde passe (28 nov.) : frais IBKR et glissement d'un tick ; run en dollars (plus de change sur des valeurs US) ; dividendes
  au compte et interdiction d'entrée la veille d'une publication (événements Eulerpool relevés à la récolte) ; plancher de
  liquidité ; revue imposée par le moteur tous les 20 trades ou à −5 % ; tracés liés à leur bracket et effacés à sa clôture ;
  contre-test (stratégie reprise d'un run, dernier jour) ; comparaison de runs côte à côte ; propositions pour le compte démo
  (version ≥ 60 trades et drawdown ≤ 10 %, ouvertes dans le ticket par le trader, job quotidien) ; coût estimé des tours.
- [ ] Taux de change quotidien pour un run en euros ; univers par filtre d'appartenance (sans historique du S&P 500, le biais de
  survie de la liste reste) ; splits dans l'historique.

## Sécurité, avant tout passage au compte réel

- Web accessible sur le réseau local uniquement ; aucune route d'ordre derrière le tunnel Cloudflare.
- Authentification propre au poste (mot de passe, cookie de session `httpOnly`, `SameSite=Strict`) avant le mode `live`.
- IB Gateway : port lié à `127.0.0.1`, jamais derrière Traefik, jamais dans la liste autorisée de Hermes. Identifiants dans le `.env` de la pile Docker.
- `TRADING_MODE=paper` par défaut, plafond dur par ordre, arrêt d'urgence.
- Passage au réel après plusieurs semaines en démo sans écart entre le poste et IBKR.

## Risques

1. Ampleur : plusieurs mois. P1 et P3 portent l'essentiel de la valeur ; P2 coûte le plus. Version réduite si l'énergie manque : TradingView pour le graphique, P1 + P3 avec un ticket saisi ou rempli par capture d'écran.
2. Stabilité de la passerelle : tranchée en P0.
3. Mémoire : 7,5 Go au total, environ 4 Go disponibles ; IB Gateway est en Java. Limiter son tas Java et mesurer en P0.
4. Confiance : un bug d'envoi coûte de l'argent. Démo d'abord, plafonds, arrêt d'urgence, tests sur tout le code qui touche à l'argent.
