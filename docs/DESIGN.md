# Design system

Flight Desk reprend le code couleur des écrans de vol Airbus (ECAM) : chaque couleur a un seul sens. Le cyan est ce que le
pilote sélectionne, le vert ce qui va bien, l'ambre la prudence, le rouge le danger, le blanc les valeurs ; l'horizon
artificiel donne le bleu ciel et le cuivre de la terre. Ni magenta ni violet, ni orange (en cockpit, l'orange se lit
prudence et se confond avec l'ambre, le cuivre et le rouge : ΔE 12 à 14, sous le seuil de 15). Les tokens vivent dans
`web/src/styles.css` (thème sombre dans `@theme`, thème clair sous `:root[data-theme="light"]`) ; le graphique les lit
par `web/src/tokens.ts`.

## Rôles

| Rôle | Token | Sombre | Clair | Usage |
|---|---|---|---|---|
| Primaire | `primary` / `on-primary` | `#e8e9e4` / `#181c20` | `#0b0e14` / `#f8f9fb` | L'action décisive d'un écran : envoyer, confirmer, enregistrer. Encre pleine, jamais confondue avec un P&L. |
| Accent, le plan | `set` / `on-set` | `#52d3ea` / `#13161c` | `#0b6a83` / `#ffffff` | Le cyan des valeurs sélectionnées par le pilote : sélection, focus, onglet actif, et tout ce qui touche au plan du trade (ligne d'entrée, outil de position, barre de risque du ticket, poignées d'un tracé sélectionné). Jamais pour des données. |
| Secondaire | `rule-strong` → `set` au survol | | | Les autres actions : contour, texte `ink-2`. |
| Gain | `good` / `good-ink` | `#3fae66` / `#6fd496` | `#127a3e` / `#0d6633` | Réservé au gain et à ce qui va bien. |
| Perte, danger | `critical` / `critical-ink` | `#d94a42` / `#ff8a80` | `#c42b2b` / `#a3201f` | Réservé à la perte, au stop, à l'arrêt d'urgence, au compte réel. |
| Prudence | `warning` | `#f3ad3d` | `#8a4b00` | Réservé aux alertes, et au signal du jour dans le journal de Hermes. |
| Hermès | `hermes` | `#f4c534` | `#6b4f0f` | L'or de son caducée : sa marque (le titre de sa fenêtre, tête de chaque réponse, conversation vide), le filet à gauche de ses réponses, sa marque qui respire pendant l'attente. Sa bulle en bas à droite et la barre de sa voix sont un voyant (`hermes-bubble`, `hermes-voice`) : verre sombre et or `#f4c534` la nuit, verre pâle et or foncé le jour, la même lueur or dans les deux, pastille des réponses à lire dans le même or, comme celle des notes non lues sur le Journal de la colonne des vues (« 9+ » au-delà de neuf) et le filet de l'avis d'une note qui arrive. Jamais pour une donnée ni une action. |
| Surfaces | `night`, `panel`, `raised` | `#181c20`, `#252b30`, `#30373d` | `#f0f2f6`, `#e1e5ec`, `#f8f9fb` | Contenu et graphique ; barres autour ; champs et sélections. |
| Filets | `rule`, `rule-strong` | `#3a4249`, `#4f5861` | `#c3c9d4`, `#9aa2b1` | Séparations ; contours de boutons. |
| Encres | `ink`, `ink-2`, `muted` | `#e8e9e4`, `#b9bfbf`, `#9aa3a7` | `#0b0e14`, `#2a2f3a`, `#4a505c` | Ce qu'on lit ; texte secondaire ; libellés. Les données des pages (courbes, points) sont en `ink`. |

Tous les textes et accents atteignent 4,5:1 sur chaque surface.

## Données du graphique

Trois teintes, vérifiées pour la séparation daltonienne et la vision normale sur chaque fond, paires toutes confondues
(méthode dataviz) : `series-1` cuivre (`#c06d33` / `#a04a0d`), `series-3` bleu ciel (`#4687d8` / `#2b61b6`), `series-4`
sarcelle (`#24997f` / `#027051`, aussi la couleur des tracés libres). S'y ajoutent `series-5`, le blanc de l'ECAM (`#c5ccd6`,
ardoise `#3d4452` en clair), et `series-2`, le jaune (`#e6c84a` / `#7c5f08`), hors des défauts. Une quatrième teinte
saturée qui passe le validateur n'existe qu'en rose ou en violet : d'où le blanc. Les niveaux des oscillateurs en `level`. Les bougies restent sobres (blanc et noir en clair, comme le
graphique TradingView du trader). Les tracés de Fibonacci gardent les couleurs de TradingView, réglables niveau par niveau.

La valeur du jour de chaque indicateur est étiquetée sur l'axe de son volet, à l'encre `night` sur la couleur de sa
courbe ou de sa barre : toute couleur qu'une courbe ou une barre peut prendre (les séries, `series-6`, les gris du
volume, `level`, les encres des histogrammes) contraste donc à 4,5:1 au moins avec `night`, dans les deux thèmes, et
reste pleine (`web/src/chart/value-tags.test.ts`). Une courbe décochée ou un volet replié n'ont pas d'étiquette.

Les étiquettes d'un même axe ne se cachent pas l'une l'autre (`web/src/chart/axis-tags.ts`) : celles des indicateurs
et, sur l'axe des prix, le dernier cours, le plan (entrée, stop, objectif), la position, les ordres, les alertes et le
cours hors séance. Chacune reste au plus près de sa valeur ; deux qui se chevauchent s'écartent l'une de l'autre, dans
l'ordre des valeurs, du moins de pixels possible au total, sans sortir du volet (un volet trop court pour toutes les
répartit également). Le nombre écrit est toujours la vraie valeur : seule l'étiquette se déplace, et un trait la relie
à son niveau exact sur l'axe, comme sur TradingView. Une valeur hors du volet attend au bord qu'elle a passé, un
triangle pointé vers elle (sauf les lignes du compte, dont l'étiquette du graphique le dit déjà). Une graduation
qu'une étiquette couvre, même en partie, est masquée.

## Identité

Un panneau d'avionique : métal gris acier en thème sombre, gris clair en thème clair ; la barre du haut et le panneau
de connexion traités en métal (`panel-metal` : un reflet en haut, une rainure en bas).

- Hermès (`AnalysesPanel.tsx`, `Caduceus`) : le caducée, bâton ailé aux deux serpents, dessiné en SVG dans la couleur
  `hermes`. Il signe sa bulle (`HermesBubble`, un voyant rond fixe en bas à droite : verre sombre comme les autres
  voyants, lampe or qui luit, halo plus large au survol et fenêtre ouverte, 48 px), le titre de sa fenêtre (`HermesWindow`, déplaçable, qui grandit depuis la bulle), l'entête
  de chaque réponse (« ☤ Hermes » et un filet or à gauche du texte), la conversation vide, et respire pendant l'attente
  à la place de l'anneau générique. La barre vocale (`VoiceBar.tsx`) est le même voyant couché : l'état au-dessus
  des barres du son, puis la prochaine étape sur un bouton or plein (« Couper », en sourdine) avec son raccourci à
  10 px. Son liseré ne s'allume que micro ouvert. Une panne s'écrit au-dessus d'elle, jamais à la place de l'état.

- Logo (`web/src/Brand.tsx`, `web/public/favicon.svg`) : un horizon artificiel dont l'horizon est une courbe de cours qui
  monte, la maquette d'avion jaune cerclée de sombre au-dessus. Couleurs fixes quel que soit le thème, comme un marquage.
- Nom au pochoir, Saira Stencil One (`font-stencil`), comme un marquage de fuselage : écran de connexion, et barre du
  haut à partir de 1 760 px.
- Écran de connexion (`LoginGate.tsx`, classes `cockpit`, `login-panel`, `bezel-plate`) : un ciel de nuit vu du cockpit
  quel que soit le thème, du bleu profond à un bleu-vert à l'horizon, quelques étoiles qui scintillent, et trois courbes
  de cours en couches pour le relief (vision synthétique), la plus proche lumineuse avec son dernier cours qui pulse.
  Figé si le système demande moins d'animations, dessiné à 30 images par seconde sinon, et gardé tel quel au
  redimensionnement. Logo et nom posés sur le ciel, mot de passe dans une plaque vissée dont le champ garde la nuit
  dans les deux thèmes ; une seule ligne d'état sous le champ (faute en rouge, moteur ou session en ambre,
  « Vérification… » et verrouillage des majuscules en gris), le bouton jamais grisé, le mot de passe faux resélectionné.
  Rien tant que le moteur n'a pas répondu : un poste déjà ouvert ne voit pas passer l'écran.
- Mise en route (`Onboarding.tsx`) : le même ciel de nuit, les six étapes numérotées au-dessus (cochées une fois
  passées, l'étape en cours en cyan), une plaque vissée par étape, titre, phrase d'intention, contenu, puis les boutons à
  droite, l'action principale en dernier. Les deux premières (accueil, compte) avant que le compte existe ; les autres
  par-dessus le poste, en dialogue plein écran, gardées en préférence pour qu'un rechargement y revienne.
- Voyants (`Annunciator`, classe `annunciator`) : verre sombre allumé dans la couleur de l'état, identique dans les deux
  thèmes. Vert compte démo, rouge compte réel, ambre mois d'observation (« Obs. J5/30 »), ambre aussi pendant un
  changement de compte. Réservés aux états qui doivent rester visibles en permanence.
- Journal de Hermes (`JournalView.tsx`) : chaque note porte une pastille et un filet à gauche dans l'accent de sa section,
  rappelé par un point dans le filtre. Ambre pour les signaux (l'irrégularité du jour qui demande un coup d'œil), cyan pour
  les revues (elles jugent le plan), encre pour les conversations, gris discret pour les notes par valeur et les autres. L'or
  de Hermès n'y entre pas : à ΔE 9,5 de l'ambre, il ne s'en distingue pas. Une note pas encore lue à l'ouverture porte
  « Nouveau » en encre sur une pastille `rule`, le temps de la visite.

## Typographie

Atkinson Hyperlegible pour les mots, comme sur le site, et B612 (la police des cockpits Airbus) pour tous les chiffres
(`tabular-nums` : chiffres d'une même largeur, virgule et deux-points serrés). Échelle : 12 (`2xs`, libellés, données), 14 (texte), 15 (`base`), 20 (`figure`, chiffres clés), 28 (`display`). Gras pour les titres et les actions primaires seulement.

Sur téléphone (sous 1100 px), les mêmes noms prennent une taille de plus : 14, 15, 17, 22 et 32 ; 13, 14, 16, 20 et 32
sous 380 px de large. Rien sous 12 px.

## Formes et élévation

Rayon 3 px pour les contrôles (`rounded-control`), 6 px pour les fenêtres. Les panneaux sont plats ; seuls les menus
(`shadow-pop`) et les fenêtres (`shadow-dialog`) portent une ombre.

## Sur téléphone

- Fenêtres et menus sont des feuilles au pied de l'écran : la poignée se tire vers le bas pour fermer, la hauteur suit
  le clavier (`--keyboard`). Seul le mantra reste au milieu (`in-the-middle`).
- Une cible fait 44 px au moins (`touch`), une icône 20 px au moins ; la croix est dessinée (`<Cross />`).
- Aucune rangée ne glisse de côté : ce qui ne tient pas va dans un menu, nommé en entier.

## Composants

Dans `styles.css`, couche `components` :

- `btn` + `btn-primary` | `btn-secondary` | `btn-danger` | `btn-ghost`, et `btn-sm` pour les petits.
- `field` pour les champs (bordure `rule`, fond `raised`, accent au focus, rouge si `aria-invalid`).
- Les cases à cocher prennent l'accent.

Un nouvel écran n'écrit pas ses propres couleurs de bouton ou de champ : il prend ces classes.

## Indicateurs

Une couleur par rôle, la même dans tous les indicateurs (`ROLE` dans `web/src/chart/indicator-catalog.ts`) :

| Rôle | Couleur | Exemples |
|---|---|---|
| Ligne principale d'un oscillateur | blanc `series-5` | RSI, MACD, K du stochastique, ROC, OBV, ATR, ADR %, CCI, ADX, bandes de Bollinger |
| Signal, moyenne d'une ligne | cuivre `series-1` | moyenne du RSI, signal du MACD, D du stochastique, ADXR, médiane de Bollinger |
| Troisième ligne, repères bas | sarcelle `series-4` | J du stochastique, fractales basses |
| Prix de référence | bleu ciel `series-3` | VWAP |
| Mouvement haussier, baissier | sarcelle, bleu ciel | +DI, −DI |
| Niveaux | gris `level`, pointillés 3/3, zone entre les deux extrêmes à 8 % de la ligne principale | RSI et KDJ 70/30 et 80/20, CCI ±100, %R −20/−80, ADX 25, zéro du MACD, du ROC et de l'AO |
| Profil de volume | un seul bleu `profile`, les vendeurs plus légers, POC en or `profile-poc` | volume profile |
| Ouvertures | jour en encre `ink-2`, semaine en bleu `open-week`, mois en violet `open-month`, année en blanc `series-5` | DO WO MO YO, et celles d'avant en pointillé |

Moyennes mobiles (simples et exponentielles) : la couleur suit l'horizon, jamais le rang. Jusqu'à 21 bougies cuivre,
jusqu'à 60 sarcelle, jusqu'à 120 bleu ciel, au-delà blanc ; deux moyennes du même horizon ne partagent jamais une teinte.
Le jaune (`series-2`) n'est donné par défaut à aucune ligne : il reste au choix du trader.

Traits de 1,5 px par défaut (réglables 1 à 3). Fond d'une zone (bande du RSI, canal de Bollinger) à 8 % de la couleur
de ses bords ; bandes de Fibonacci à 6 %. Histogrammes du MACD, de l'EWO et de l'AO dans les encres du gain et de la perte : la
barre qui s'éloigne de zéro en pleine couleur, celle qui y revient estompée à 65 %, jamais creuse (l'étiquette de l'axe garde
la couleur pleine) ; de même pour le volume faible. Barres de volume : gris au quotidien, sarcelle et cuivre pour le volume fort,
blanc pour le churn. Fibonacci : couleurs de TradingView, réglables.
