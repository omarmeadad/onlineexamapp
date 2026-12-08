#!/bin/sh
# Records one video per role (recordings/1-faculty.mp4 … 5-admin.mp4).
# On Linux without a screen it runs inside a virtual display (xvfb-run), so the
# student's browser can be a real window. Needs ffmpeg for the final MP4 files.
set -e
cd "$(dirname "$0")/.."
rm -rf recordings/raw recordings/*.mp4
if [ "$(uname)" = "Linux" ] && [ -z "$DISPLAY" ] && command -v xvfb-run >/dev/null 2>&1; then
  RECORD=1 xvfb-run -a -s "-screen 0 1280x800x24" npx playwright test tests/journey.spec.ts
else
  RECORD=1 npx playwright test tests/journey.spec.ts
fi
node scripts/join-recordings.mjs
