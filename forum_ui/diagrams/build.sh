#!/bin/bash
# Renders the Mermaid diagrams to PNGs for the site, wide (left to right) and
# narrow (top to bottom, for phones). Run after editing a .mmd file and commit
# the PNGs with it. Uses the installed Chrome instead of downloading one.
# Usage: forum_ui/diagrams/build.sh

set -euo pipefail
cd "$(dirname "$0")"
here=$(pwd)

export PUPPETEER_SKIP_DOWNLOAD=1
export PUPPETEER_EXECUTABLE_PATH="${PUPPETEER_EXECUTABLE_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
render() { npx -y @mermaid-js/mermaid-cli@12.2.0 -q -c "$here/config.json" -b white -s 2 -i "$1" -o "$2"; }

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
for source in *.mmd; do
  name="${source%.mmd}"
  render "$here/$source" "$here/../src/assets/$name-wide.png"
  sed '1s/^flowchart LR/flowchart TD/' "$source" > "$tmp/$source"
  render "$tmp/$source" "$here/../src/assets/$name-narrow.png"
done
