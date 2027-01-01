#!/bin/bash
# Lets Ligatures show photos and files from iMessage and texts, or stops it:
#   bash attachments.sh          bash attachments.sh off
# macOS keeps Messages’ files private, and only you can let a program read them. This installs one
# small program for that, Ligatures Attachments, which opens files in Messages’ Attachments folder
# and nothing else. Its source: https://github.com/samrgray/ligatures/blob/main/mac-reader/reader.c
# This never changes your Mac’s security settings. It opens the right one, and you decide.
set -euo pipefail

DIR="$HOME/Library/Application Support/Ligatures Helper"
LABEL="com.samrgray.ligature.helper"
READER="com.samrgray.ligature.attachments"
PLIST="$HOME/Library/LaunchAgents/$READER.plist"
APP="$HOME/Applications/Ligatures Attachments.app"
CONFIG="$DIR/config.json"
NODE="$DIR/node/bin/node"
SUM=3ca14b3280a2504992a58346dadddf62a38f1e908e3d495067cbf9722f1a9ef9

fail() { echo; echo "$1" >&2; exit 1; }
ask() { "$NODE" "$DIR/helper.mjs" "$CONFIG" "$1"; }
sum() { shasum -a 256 "$1" 2>/dev/null | cut -d' ' -f1; }

off() {
  launchctl bootout "gui/$(id -u)/$READER" 2>/dev/null || true
  rm -f "$PLIST" "$DIR/attachments.sock"
  rm -rf "$APP"
  echo "Removed Ligatures Attachments. Photos and files from iMessage no longer show in Ligatures."
  echo "If it’s still listed in System Settings, Privacy & Security, Full Disk Access, select it and press −."
}

on() {
  local site tmp f i
  site="$("$NODE" -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).site' "$CONFIG")"
  tmp="$(mktemp -d)"
  trap "rm -rf '$tmp'" EXIT
  for f in helper.mjs typing.mjs; do
    curl -fsSL "$site/mac/$f" -o "$tmp/$f" || fail "Couldn’t download it. Nothing was changed."
    "$NODE" --check "$tmp/$f" 2>/dev/null || fail "The download was damaged. Nothing was changed. Try again."
  done
  # macOS gives the permission to these exact bytes, so leave the program alone if it’s already here.
  if [ "$(sum "$APP/Contents/MacOS/reader")" != "$SUM" ]; then
    curl -fsSL "$site/mac/attachments.tar.gz" -o "$tmp/app.tar.gz" || fail "Couldn’t download it. Nothing was changed."
    tar -xzf "$tmp/app.tar.gz" -C "$tmp" 2>/dev/null || true
    [ "$(sum "$tmp/Ligatures Attachments.app/Contents/MacOS/reader")" = "$SUM" ] && codesign --verify --strict "$tmp/Ligatures Attachments.app" 2>/dev/null ||
      fail "The download was damaged. Nothing was changed. Try again."
    mkdir -p "$HOME/Applications"
    rm -rf "$APP"
    mv "$tmp/Ligatures Attachments.app" "$APP"
  fi
  for f in helper.mjs typing.mjs; do mv -f "$tmp/$f" "$DIR/$f"; done

  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$READER</string>
  <key>AssociatedBundleIdentifiers</key><string>$READER</string>
  <key>ProgramArguments</key><array><string>$APP/Contents/MacOS/reader</string></array>
  <key>Sockets</key><dict><key>Listeners</key><dict>
    <key>SockPathName</key><string>$DIR/attachments.sock</string>
    <key>SockPathMode</key><integer>384</integer>
  </dict></dict>
  <key>inetdCompatibility</key><dict><key>Wait</key><false/></dict>
</dict></plist>
PLIST
  launchctl bootout "gui/$(id -u)/$READER" 2>/dev/null || true
  rm -f "$DIR/attachments.sock"
  # Starting right after stopping can fail for a moment.
  for i in 1 2 3 4 5; do
    launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null && break
    [ "$i" = 5 ] && fail "macOS wouldn’t start it. Restart the Mac, then run this again."
    sleep 1
  done
  launchctl kickstart -k "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || fail "Installed, but the helper isn’t running. Restart the Mac and it will start by itself."

  local state
  state="$(ask attachments)"
  if [ "$state" = denied ]; then
    echo
    echo "Now it’s your choice. macOS has no permission for Messages’ files alone: Full Disk Access"
    echo "allows a program to read every file in your account. Ligatures Attachments is"
    echo "built to open only the photos and files in Messages’ Attachments folder, and can’t go online."
    echo
    echo "To allow it, in the two windows that just opened:"
    echo "  1. Drag Ligatures Attachments from Finder into the Full Disk Access list."
    echo "  2. Make sure its switch is on."
    echo
    echo "Waiting for you… (Control-C stops waiting. You can still allow it later.)"
    open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles" 2>/dev/null || true
    open -R "$APP" 2>/dev/null || true
    for ((i = 0; i < 300; i++)); do
      sleep 2
      state="$(ask attachments)"
      [ "$state" = denied ] || break
    done
    [ "$state" = denied ] && fail "Not allowed yet, so photos and files from iMessage won’t show. Run this again to carry on."
  fi
  [ "$state" = on ] || fail "Ligatures Attachments isn’t answering ($state). Restart the Mac, then run this again."
  echo "Allowed. Trying a recent photo…"
  ask photos
}

main() {
  [ "$(uname)" = Darwin ] || fail "This only runs on a Mac."
  [ -f "$CONFIG" ] && [ -x "$NODE" ] || fail "Connect this Mac to Ligatures first, in Settings."
  case "${1:-on}" in
    on) on ;;
    off) off ;;
    *) fail "Copy the whole command from Settings in Ligatures." ;;
  esac
}

# In a function, so a download cut off halfway does nothing.
main "$@"
