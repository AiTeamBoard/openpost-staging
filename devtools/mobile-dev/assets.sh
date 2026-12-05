#!/usr/bin/env bash
# Test media for the mobile dev environment (devtools/mobile-dev): short vertical 9:16 clips, one
# horizontal clip and a few pictures, all with readable labels. Cached: existing files are kept.
# Usage: assets.sh <dir>
set -euo pipefail
DIR="${1:?usage: assets.sh <dir>}"
mkdir -p "$DIR"
command -v ffmpeg >/dev/null || { echo "ffmpeg is required" >&2; exit 1; }

FONT=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf
HAS_TEXT=0
FILTERS="$(ffmpeg -hide_banner -filters 2>/dev/null || true)"
if [[ "$FILTERS" == *" drawtext "* ]] && [ -f "$FONT" ]; then HAS_TEXT=1; else echo "  (no drawtext / font: media without labels)"; fi

label() { # text size y → drawtext filter (or nothing)
  if [ "$HAS_TEXT" = 1 ]; then
    printf ",drawtext=fontfile=%s:text='%s':fontsize=%s:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=12:x=(w-text_w)/2:y=%s" "$FONT" "$1" "$2" "$3"
  fi
}
timecode() { # size y
  if [ "$HAS_TEXT" = 1 ]; then
    printf ",drawtext=fontfile=%s:text='%%{pts\\:hms}':fontsize=%s:fontcolor=yellow:box=1:boxcolor=black@0.6:boxborderw=12:x=(w-text_w)/2:y=%s" "$FONT" "$1" "$2"
  fi
}

clip() { # name w h seconds freq title
  local out="$DIR/$1.mp4"
  [ -s "$out" ] && return 0
  echo "  · $1.mp4"
  ffmpeg -hide_banner -loglevel error -y \
    -f lavfi -i "testsrc2=size=$2x$3:rate=30:duration=$4" \
    -f lavfi -i "sine=frequency=$5:sample_rate=44100:duration=$4" \
    -vf "format=yuv420p$(label "$6" $(( $2 / 14 )) "h*0.12")$(timecode $(( $2 / 10 )) "h*0.78")" \
    -c:v libx264 -preset veryfast -crf 30 -g 30 -c:a aac -b:a 64k -shortest -movflags +faststart "$out"
}

picture() { # file w h color title
  local out="$DIR/$1"
  [ -s "$out" ] && return 0
  echo "  · $1"
  ffmpeg -hide_banner -loglevel error -y \
    -f lavfi -i "color=c=$4:size=$2x$3,format=rgb24" -frames:v 1 -update 1 \
    -vf "drawgrid=w=$(( $2 / 8 )):h=$(( $2 / 8 )):t=2:c=white@0.25$(label "$5" $(( $2 / 14 )) "(h-text_h)/2")" \
    "$out"
}

echo "Media → $DIR"
clip "reels-menu-9x16" 720 1280 12 440 "Reels — зимнее меню"
clip "shorts-kitchen-9x16" 720 1280 15 523 "Shorts — кухня"
clip "story-delivery-9x16" 720 1280 9 660 "Сторис: доставка"
clip "review-horizontal-16x9" 1280 720 30 330 "Обзор RestoApp 16:9"
clip "intro-logo-9x16" 720 1280 4 880 "Заставка RestoApp"
picture "post-menu-4x5.jpg" 1080 1350 "#0D264F" "Новое меню"
picture "banner-wide-16x9.png" 1600 900 "#19AA1E" "Баннер RestoApp"
picture "story-promo-9x16.jpg" 1080 1920 "#C13584" "Акция — скидка 20"
picture "logo-restoapp.png" 512 512 "#E62117" "RestoApp"
du -sh "$DIR" | awk '{print "  total " $1}'
