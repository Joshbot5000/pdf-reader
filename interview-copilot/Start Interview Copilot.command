#!/bin/bash
# Double-click this file in Finder to start Interview Copilot and open it in Chrome.
# Keep this window open while you use the app; close it (or press Ctrl+C) to stop.
cd "$(dirname "$0")"

echo ""
echo "  Interview Copilot"
echo "  ================="
echo ""

# Node.js installed from nodejs.org or Homebrew lives here; Terminal may not have it on PATH yet.
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is needed first. Opening the download page…"
  echo "Install the LTS version, then double-click this file again."
  open "https://nodejs.org"
  read -n 1 -s -r -p "Press any key to close."
  exit 1
fi
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  echo "Your Node.js is too old ($(node -v)). Install the LTS version from nodejs.org, then try again."
  open "https://nodejs.org"
  read -n 1 -s -r -p "Press any key to close."
  exit 1
fi

URL="http://localhost:3939"
open_browser() {
  open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"
}

# Already running (e.g. from another window)? Just open it.
if curl -s -o /dev/null "$URL"; then
  echo "Already running - opening it in Chrome."
  open_browser
  sleep 2
  exit 0
fi

# Install or update what the app needs (first run, or after an update).
if [ ! -d node_modules ] || [ package.json -nt node_modules ]; then
  echo "Downloading what the app needs (first time only, about a minute)…"
  if ! npm install --no-audit --no-fund --loglevel=error; then
    echo ""
    echo "The download failed. Check your internet connection, then try again."
    read -n 1 -s -r -p "Press any key to close."
    exit 1
  fi
  touch node_modules
fi

# Open Chrome as soon as the server answers.
( for _ in $(seq 1 40); do
    if curl -s -o /dev/null "$URL"; then open_browser; exit 0; fi
    sleep 0.25
  done ) &

echo "Starting… Chrome will open by itself."
echo "Leave this window open during your interview. Close it to stop the app."
echo ""
node server.mjs
echo ""
read -n 1 -s -r -p "The app stopped. Press any key to close."
