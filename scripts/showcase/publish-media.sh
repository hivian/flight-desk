#!/usr/bin/env bash
# The English showcase turned into the README's and the site's media: screens in WebP at 1600 px, a GIF of the voice
# film for the README, and the social preview. The site's trailer is made apart (a film of its own, site/media).
#   npm run build && SHOWCASE_LANG=en npm run showcase /tmp/showcase-en && scripts/showcase/publish-media.sh /tmp/showcase-en [gif-start] [gif-seconds]
set -euo pipefail

from=${1:?the showcase folder}
gif_start=${2:-3}
gif_seconds=${3:-41}
root=$(cd "$(dirname "$0")/../.." && pwd)
ffmpeg=$(command -v ffmpeg || echo "$root/node_modules/ffmpeg-static/ffmpeg")
site="$root/site/media"
readme="$root/docs/media"
mkdir -p "$site" "$readme"

# The showcase's file names, then the published ones.
while read -r shot name; do
  "$ffmpeg" -nostdin -loglevel error -y -i "$from/$shot.png" -vf "scale=1600:-2:flags=lanczos" -c:v libwebp -quality 82 "$site/$name.webp"
done <<'LIST'
01-graphique-indicateurs chart
02-plan-et-ticket plan-and-ticket
03-recapitulatif-avant-envoi order-summary
04-oscillateurs oscillators
05-volume-profile volume-profile
06-analyse-performance performance
07-trades trades
08-calendrier calendar
11-limites-mois-observation observation-month
13-alerte-prix price-alert
14-arbre-des-objets object-tree
16-mantra mantra
17-analyse-ia ai-analysis
18-labo lab
19-voix voice
20-scanner scanner
21-setups setups
22-stop-suiveur trailing-stop
23-verrou-du-jour day-lock
LIST

# The phone's screens, twice the size they are shown at.
for name in now chart ticket hermes logbook; do
  "$ffmpeg" -nostdin -loglevel error -y -i "$from/phone-$name.png" -vf "scale=780:-2:flags=lanczos" -c:v libwebp -quality 82 "$site/phone-$name.webp"
done

cp "$root/web/public/logo.svg" "$site/"

# The README's loop: the voice film's two turns and the analysis landing, 800 px wide, 8 frames a second, its own palette.
"$ffmpeg" -loglevel error -y -ss "$gif_start" -t "$gif_seconds" -i "$from/flight-desk-voice.mp4" \
  -vf "fps=8,scale=800:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle" \
  "$readme/demo.gif"

du -h "$readme/demo.gif" | sed 's/^/  /'
echo "Media written to docs/media and site/media. The social preview: scripts/showcase/social-preview.html, shot at 1280x640."
