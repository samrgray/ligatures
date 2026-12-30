#!/bin/bash
# Turns typing indicators in Ligatures on or off, for Signal or iMessage. Both are optional extras
# to the Ligatures helper, and each works without the other.
#   bash typing.sh signal          bash typing.sh signal off
#   bash typing.sh imessage        bash typing.sh imessage off
# This never changes your Mac’s security settings. iMessage needs two of them off, which only you
# can do; if they’re on, this says so and stops.
set -euo pipefail

DIR="$HOME/Library/Application Support/Ligatures Helper"
LABEL="com.samrgray.ligature.helper"
CONFIG="$DIR/config.json"
NODE="$DIR/node/bin/node"
VALIDATION=/Library/Preferences/com.apple.security.libraryvalidation.plist

fail() { echo; echo "$1" >&2; exit 1; }

# save SERVICE: takes the settings from $SETTINGS, or removes the service if that’s empty.
save() {
  SERVICE="$1" SETTINGS="${2:-}" "$NODE" -e '
    const fs = require("fs");
    const { SERVICE, SETTINGS } = process.env;
    const [file] = process.argv.slice(1);
    const c = JSON.parse(fs.readFileSync(file, "utf8"));
    c.typing = { ...c.typing, [SERVICE]: SETTINGS ? JSON.parse(SETTINGS) : undefined };
    fs.writeFileSync(`${file}.new`, JSON.stringify(c), { mode: 0o600 });
    fs.renameSync(`${file}.new`, file);
  ' "$CONFIG"
}

restart() { launchctl kickstart -k "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || fail "Saved, but the helper isn’t running. Restart the Mac and it will start by itself."; }

update() {
  local site
  site="$("$NODE" -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).site' "$CONFIG")"
  curl -fsSL "$site/mac/helper.mjs" -o "$DIR/helper.mjs"
  curl -fsSL "$site/mac/typing.mjs" -o "$DIR/typing.mjs"
}

signal_on() {
  local cli brew
  find_cli() { local p; for p in /opt/homebrew/bin/signal-cli /usr/local/bin/signal-cli; do [ -x "$p" ] && echo "$p" && return; done; return 1; }
  if ! cli="$(find_cli)"; then
    for brew in /opt/homebrew/bin/brew /usr/local/bin/brew ""; do [ -n "$brew" ] && [ -x "$brew" ] && break; done
    [ -n "$brew" ] || fail "This uses signal-cli, which comes from Homebrew. Install Homebrew from https://brew.sh, then run this again."
    echo "Installing signal-cli with Homebrew…"
    "$brew" install signal-cli
    cli="$(find_cli)" || fail "signal-cli didn’t install."
  fi
  umask 077
  # signal-cli only runs once at a time, so stop the helper’s first if this was already on.
  if [ -d "$DIR/signal" ]; then save signal; restart; sleep 3; fi
  mkdir -p "$DIR/signal"
  if ! "$cli" --data-dir "$DIR/signal" listAccounts 2>/dev/null | grep -q .; then
    echo
    echo "On your phone, open Signal, then Settings, Linked devices, Link new device, and scan this."
    echo "If it offers to transfer your messages, choose not to. This only needs to know who’s typing."
    echo
    "$cli" --data-dir "$DIR/signal" link -n "Ligatures typing" </dev/tty || fail "It wasn’t linked. Run this again for a new code."
  fi
  update
  save signal "$(CLI="$cli" D="$DIR/signal" "$NODE" -p 'JSON.stringify({ command: process.env.CLI, dir: process.env.D })')"
  restart
  echo
  echo "Done. Typing now shows for Signal conversations with one person, both ways."
  echo "It needs Typing indicators on in Signal on your phone, under Settings, Privacy."
  echo "Signal stops old versions after a few months. If typing stops showing: brew upgrade signal-cli"
}

signal_off() {
  save signal
  restart
  rm -rf "$DIR/signal"
  echo "Signal typing is off. In Signal on your phone, open Settings, Linked devices, and remove “Ligatures typing”."
}

imessage_on() {
  local off=""
  csrutil status 2>/dev/null | grep -q 'enabled\.$' && off="System Integrity Protection"
  [ "$(defaults read "$VALIDATION" DisableLibraryValidation 2>/dev/null || true)" = 1 ] || off="${off:+$off and }Library Validation"
  [ -z "$off" ] || fail "Still on: $off. BlueBubbles can’t see typing until both protections are off.
This won’t turn them off for you, and nothing was changed. Settings in Ligatures says what
they protect and how to switch them. BlueBubbles’ own steps: https://docs.bluebubbles.app/private-api/installation"

  local port password
  read -r -p "BlueBubbles’ local port (press Return for 1234): " port </dev/tty
  port="${port:-1234}"
  [[ "$port" =~ ^[0-9]{2,5}$ ]] || fail "That isn’t a port number."
  read -r -s -p "BlueBubbles’ server password (it won’t show): " password </dev/tty
  echo
  PORT="$port" PASSWORD="$password" "$NODE" -e '
    const { PORT, PASSWORD } = process.env;
    const u = new URL(`http://127.0.0.1:${PORT}/api/v1/server/info`);
    u.searchParams.set("password", PASSWORD);
    fetch(u).then(async (r) => {
      if (r.status === 401) throw new Error("BlueBubbles didn’t accept that password.");
      const { data } = await r.json();
      if (!data?.private_api) throw new Error("Turn on Private API in BlueBubbles’ settings.");
      if (!data.helper_connected) throw new Error("BlueBubbles’ Private API isn’t connected to Messages yet. Quit and reopen BlueBubbles.");
    }).catch((e) => { console.error(e.cause ? "BlueBubbles isn’t running on this Mac, or uses another port." : e.message); process.exit(1); });
  ' || fail "Fix that, then run this again. Nothing was changed."
  update
  umask 077
  save imessage "$(PORT="$port" PASSWORD="$password" "$NODE" -p 'JSON.stringify({ url: `http://127.0.0.1:${process.env.PORT}`, password: process.env.PASSWORD })')"
  restart
  echo
  echo "Done. Typing now shows for iMessage conversations with one person, both ways."
}

imessage_off() {
  save imessage
  restart
  echo "iMessage typing is off. You can quit and delete BlueBubbles."
  echo
  echo "Your Mac’s protections are still off. To turn them back on:"
  echo "1. In Terminal: sudo defaults delete $VALIDATION DisableLibraryValidation"
  echo "2. Shut down. Apple silicon: hold the power button until startup options appear, then Options."
  echo "   Intel: turn it on and hold Command-R."
  echo "3. From the menu bar: Utilities, Terminal. Type: csrutil enable"
  echo "4. Restart. Then csrutil status in Terminal should say “enabled”."
}

main() {
  [ "$(uname)" = Darwin ] || fail "This only runs on a Mac."
  [ -f "$CONFIG" ] && [ -x "$NODE" ] || fail "Connect this Mac to Ligatures first, in Settings."
  case "${1:-} ${2:-on}" in
    "signal on") signal_on ;;
    "signal off") signal_off ;;
    "imessage on") imessage_on ;;
    "imessage off") imessage_off ;;
    *) fail "Copy the whole command from Settings in Ligatures." ;;
  esac
}

# In a function, so a download cut off halfway does nothing.
main "$@"
