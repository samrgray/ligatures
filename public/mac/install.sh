#!/bin/bash
# Connects this Mac to Ligatures, so your Signal, iMessage and text messages show there.
# It installs a small helper for your account only (no administrator password), its own copy of
# Node to run it, and a login item that keeps it running. It keeps the Mac from sleeping while
# plugged in. To remove it all: bash install.sh uninstall
set -euo pipefail

DIR="$HOME/Library/Application Support/Ligatures Helper"
LABEL="com.samrgray.ligature.helper"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

fail() { echo; echo "$1" >&2; exit 1; }

main() {
  [ "$(uname)" = Darwin ] || fail "This only runs on a Mac."
  if [ "${1:-}" = uninstall ]; then
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    if [ -d "$HOME/Applications/Ligatures Attachments.app" ]; then
      launchctl bootout "gui/$(id -u)/com.samrgray.ligature.attachments" 2>/dev/null || true
      rm -rf "$HOME/Library/LaunchAgents/com.samrgray.ligature.attachments.plist" "$HOME/Applications/Ligatures Attachments.app"
      echo "If Ligatures Attachments is still listed in System Settings, Privacy & Security, Full Disk Access, select it and press −."
    fi
    [ -d "$DIR/signal" ] && echo "In Signal on your phone, open Settings, Linked devices, and remove “Ligatures typing”."
    rm -rf "$DIR"
    echo "Removed the Ligatures helper from this Mac."
    exit 0
  fi

  local site="${1:-}" code="${2:-}"
  case "$site" in https://*|http://localhost:*) ;; *) fail "Copy the whole command from Settings in Ligatures." ;; esac
  [ -n "$code" ] || fail "Copy the whole command from Settings in Ligatures."

  mkdir -p "$DIR" "$HOME/Library/LaunchAgents"
  chmod 700 "$DIR"
  local tmp
  tmp="$(mktemp -d)"
  trap "rm -rf '$tmp'" EXIT

  if ! "$DIR/node/bin/node" --version 2>/dev/null | grep -q '^v24\.'; then
    echo "Downloading Node…"
    local arch=x64 base=https://nodejs.org/dist/latest-v24.x file
    [ "$(uname -m)" = arm64 ] && arch=arm64
    curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/sums"
    file="$(awk '{print $2}' "$tmp/sums" | grep -- "-darwin-$arch.tar.gz\$")"
    curl -fL --progress-bar "$base/$file" -o "$tmp/$file"
    (cd "$tmp" && grep " $file\$" sums | shasum -a 256 -c - >/dev/null) || fail "The Node download was damaged. Try again."
    rm -rf "$DIR/node"
    mkdir "$DIR/node"
    tar -xzf "$tmp/$file" -C "$DIR/node" --strip-components 1
  fi
  local node="$DIR/node/bin/node"
  curl -fsSL "$site/mac/helper.mjs" -o "$DIR/helper.mjs"
  curl -fsSL "$site/mac/typing.mjs" -o "$DIR/typing.mjs"

  echo
  echo "In Beeper on this Mac, open Settings, then Integrations. Turn on the Desktop API,"
  echo "press + next to Approved connections, and copy the token it gives you."
  echo
  local beeper=""
  read -r -s -p "Paste the Beeper token (it won’t show), then press Return: " beeper </dev/tty
  echo
  [ -n "$beeper" ] || fail "No token. Run the command again when you have it."

  umask 077
  # Values go in through the environment, so they aren’t in any process’s arguments.
  SITE="$site" BEEPER="$beeper" "$node" -e '
    const { SITE: site, BEEPER } = process.env;
    require("fs").writeFileSync(process.argv[1], JSON.stringify({ site, beeper: { token: BEEPER.trim() } }));
  ' "$tmp/config.json"
  echo "Checking Beeper…"
  "$node" "$DIR/helper.mjs" "$tmp/config.json" check || fail "Fix that, then run the command again."

  SITE="$site" CODE="$code" NAME="$(scutil --get ComputerName 2>/dev/null || hostname -s)" "$node" -e '
    const fs = require("fs");
    const { SITE, CODE, NAME } = process.env;
    const [from, to] = process.argv.slice(1);
    fetch(`${SITE}/api/mac/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: CODE, name: NAME }) })
      .then(async (r) => {
        const b = await r.json();
        if (!r.ok) throw new Error(b.error);
        let typing; // keep the typing extras, if they were on
        try { ({ typing } = JSON.parse(fs.readFileSync(to, "utf8"))); } catch {}
        fs.writeFileSync(to, JSON.stringify({ ...JSON.parse(fs.readFileSync(from, "utf8")), token: b.token, typing }), { mode: 0o600 });
      })
      .catch((e) => { console.error(e.message); process.exit(1); });
  ' "$tmp/config.json" "$DIR/config.json" || fail "Couldn’t connect to Ligatures."

  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/caffeinate</string><string>-s</string>
    <string>$node</string><string>$DIR/helper.mjs</string><string>$DIR/config.json</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$DIR/helper.log</string>
  <key>StandardErrorPath</key><string>$DIR/helper.log</string>
</dict></plist>
PLIST
  : > "$DIR/helper.log"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  # Starting right after stopping can fail for a moment.
  local i
  for i in 1 2 3 4 5; do
    launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null && break
    [ "$i" = 5 ] && fail "macOS wouldn’t start the helper. Restart the Mac and it will start by itself."
    sleep 1
  done
  echo
  echo "Done. Keep Beeper open on this Mac, and your messages will show on each contact in Ligatures."
}

# In a function, so a download cut off halfway does nothing.
main "$@"
