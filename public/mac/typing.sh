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
TOOLS="$DIR/signal-cli"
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

# Prints the version, address and SHA-256 of the newest release of $1 on GitHub with a file matching $2.
newest() {
  "$NODE" -e '
    const [repo, file] = process.argv.slice(1);
    fetch(`https://api.github.com/repos/${repo}/releases?per_page=10`, { headers: { accept: "application/vnd.github+json", "user-agent": "ligatures-helper" }, signal: AbortSignal.timeout(30000) })
      .then(async (r) => {
        if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
        for (const x of await r.json()) {
          const a = !x.draft && !x.prerelease && x.assets.find((a) => new RegExp(file).test(a.name) && /^sha256:[0-9a-f]{64}$/.test(a.digest));
          if (a) return console.log(x.tag_name, a.browser_download_url, a.digest.slice(7));
        }
        throw new Error("No release for this Mac.");
      })
      .catch((e) => { console.error(e.cause ? "Couldn’t reach GitHub." : e.message); process.exit(1); });
  ' "$1" "$2"
}

# unpack ADDRESS SHA256 FOLDER: downloads it, checks it arrived whole, and unpacks it.
unpack() {
  curl -fL --progress-bar "$1" -o "$TMP/download" || return 1
  echo "$2  $TMP/download" | shasum -a 256 -c - >/dev/null 2>&1 || { echo "The download was damaged." >&2; return 1; }
  rm -rf "$3"
  mkdir -p "$3"
  tar -xzf "$TMP/download" -C "$3" --strip-components 1
}

# signal-cli and the Java it needs, in the helper’s own folder like its Node. No Homebrew, MacPorts
# or administrator password, and the same on Intel and Apple silicon. Gets a newer one if there is one.
get_signal_cli() {
  local arch=x64 lib=amd64 cli java
  # Under Rosetta, uname says Intel; ask about the Mac itself.
  if [ "$(uname -m)" = arm64 ] || [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then arch=aarch64; lib=aarch64; fi
  cli="$(newest AsamK/signal-cli '^signal-cli-[0-9.]+\.tar\.gz$')" || return 1
  java="$(newest adoptium/temurin25-binaries "^OpenJDK25U-jre_${arch}_mac_hotspot_.*\\.tar\\.gz$")" || return 1
  [ -x "$TOOLS/signal-cli" ] && [ "$(cat "$TOOLS/version" 2>/dev/null)" = "$cli $java" ] && return 0

  rm -rf "$TOOLS.new"
  mkdir -p "$TOOLS.new"
  set -- $cli
  echo "Downloading signal-cli ${1#v}…"
  unpack "$2" "$3" "$TOOLS.new/app" || return 1
  set -- $java
  echo "Downloading Java, which it runs on…"
  unpack "$2" "$3" "$TOOLS.new/java" || return 1
  unzip -l "$TOOLS.new"/app/lib/libsignal-client-*.jar | grep "_$lib.dylib" >/dev/null || { echo "This version of signal-cli no longer runs on this kind of Mac." >&2; return 1; }
  cat > "$TOOLS.new/signal-cli" <<'RUN'
#!/bin/bash
here="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME="$here/java/Contents/Home"
exec "$here/app/bin/signal-cli" "$@"
RUN
  chmod 755 "$TOOLS.new/signal-cli"
  "$TOOLS.new/signal-cli" --version || { echo "signal-cli doesn’t start on this Mac." >&2; return 1; }
  echo "$cli $java" > "$TOOLS.new/version"
  rm -rf "$TOOLS"
  mv "$TOOLS.new" "$TOOLS"
}

signal_on() {
  local cli="$TOOLS/signal-cli"
  umask 077
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP" "$TOOLS.new"' EXIT
  # signal-cli only runs once at a time, so stop the helper’s first if this was already on.
  if [ -d "$DIR/signal" ]; then save signal; restart; sleep 3; fi
  if ! get_signal_cli; then
    [ -x "$cli" ] || fail "signal-cli didn’t install. Nothing was changed. Try again in a while."
    echo "Carrying on with the signal-cli already here."
  fi
  mkdir -p "$DIR/signal"
  if ! "$cli" --data-dir "$DIR/signal" listAccounts 2>/dev/null | grep . >/dev/null; then
    echo
    echo "On your phone, open Signal, then Settings, Linked devices, Link new device, and scan this."
    echo "If it offers to transfer your messages, choose not to. This only needs to know who’s typing."
    echo "If the code doesn’t fit, make the Terminal window bigger and run this again."
    echo
    "$cli" --data-dir "$DIR/signal" link -n "Ligatures typing" </dev/tty || fail "It wasn’t linked. Run this again for a new code."
  fi
  update
  save signal "$(CLI="$cli" D="$DIR/signal" "$NODE" -p 'JSON.stringify({ command: process.env.CLI, dir: process.env.D })')"
  restart
  echo
  echo "Done. Typing now shows for Signal conversations with one person, both ways."
  echo "It needs Typing indicators on in Signal on your phone, under Settings, Privacy."
  echo "Signal stops old versions after a few months. If typing stops showing, run this again to update it."
}

signal_off() {
  save signal
  restart
  rm -rf "$DIR/signal" "$TOOLS"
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
