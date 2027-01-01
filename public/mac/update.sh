#!/bin/bash
# Updates the Ligatures helper on this Mac and restarts it. Your connection, Beeper token and
# typing extras stay as they are. Installed by install.sh; Settings in Ligatures shows this command.
set -euo pipefail

DIR="$HOME/Library/Application Support/Ligatures Helper"
LABEL="com.samrgray.ligature.helper"
CONFIG="$DIR/config.json"
NODE="$DIR/node/bin/node"

fail() { echo; echo "$1" >&2; exit 1; }

main() {
  [ "$(uname)" = Darwin ] || fail "This only runs on a Mac."
  [ -f "$CONFIG" ] && [ -x "$NODE" ] || fail "The Ligatures helper isn’t on this Mac. Run this on the Mac you connected."
  local site tmp f
  site="$("$NODE" -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).site' "$CONFIG")"
  tmp="$(mktemp -d)"
  trap "rm -rf '$tmp'" EXIT
  # Only replace what’s there once all of it has arrived in one piece.
  for f in helper.mjs typing.mjs; do
    curl -fsSL "$site/mac/$f" -o "$tmp/$f" || fail "Couldn’t download the update. Nothing was changed."
    "$NODE" --check "$tmp/$f" 2>/dev/null || fail "The download was damaged. Nothing was changed. Try again."
  done
  for f in helper.mjs typing.mjs; do mv -f "$tmp/$f" "$DIR/$f"; done
  launchctl kickstart -k "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || fail "Updated, but the helper isn’t running. Restart the Mac and it will start by itself."
  echo "Done. The Ligatures helper is up to date."
  echo "Checking photos from iMessage…"
  "$NODE" "$DIR/helper.mjs" "$CONFIG" photos || true
}

# In a function, so a download cut off halfway does nothing.
main "$@"
