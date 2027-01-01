#!/bin/bash
# Tests the whole setup on a throwaway Mac (GitHub’s), with Beeper’s stand-in: bash mac-reader/test.sh BUILT
# macOS doesn’t guard Messages’ folder there (System Integrity Protection is off), so a locked folder
# stands in for the missing permission. Never run it on a real Mac: it replaces the helper’s settings.
set -uo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "Only for GitHub’s Macs."; exit 1; }
built="$1"
DIR="$HOME/Library/Application Support/Ligatures Helper"
bad=0
is() { if [[ "$2" == $3 ]]; then echo "ok   $1"; else echo "FAIL $1: $2"; bad=1; fi; }
ask() { "$DIR/node/bin/node" -e '
  const s = require("net").createConnection(process.argv[1]); const all = [];
  s.on("connect", () => s.write(process.argv[2] + "\n")); s.on("data", (b) => all.push(b));
  s.on("error", (e) => console.log(e.code)); s.on("end", () => { const b = Buffer.concat(all); const at = b.indexOf(10); console.log(b.toString("utf8", 0, at) + " " + (b.length - at - 1)); });
' "$DIR/attachments.sock" "$1"; }

sw_vers; uname -m; csrutil status
site=http://127.0.0.1:8799
mkdir -p "$DIR/node/bin"; ln -sf "$(command -v node)" "$DIR/node/bin/node"
cp public/mac/helper.mjs public/mac/typing.mjs "$DIR/"
echo "{\"site\":\"$site\",\"token\":\"x\",\"beeper\":{\"token\":\"mock-beeper\",\"url\":\"http://localhost:8791\"}}" > "$DIR/config.json"
mkdir -p /tmp/site/mac && cp public/mac/* /tmp/site/mac/ && cp "$built/attachments.tar.gz" /tmp/site/mac/
is "checksum in attachments.sh" "$(grep -c "^SUM=$(shasum -a 256 "$built/Ligatures Attachments.app/Contents/MacOS/reader" | cut -d' ' -f1)$" public/mac/attachments.sh)" 1
sum="$(shasum -a 256 "$built/Ligatures Attachments.app/Contents/MacOS/reader" | cut -d' ' -f1)"
sed -i '' "s/^SUM=.*/SUM=$sum/" /tmp/site/mac/attachments.sh
(cd /tmp/site && python3 -m http.server 8799 --bind 127.0.0.1 >/dev/null 2>&1 &)
node scripts/mock-beeper.mjs >/dev/null 2>&1 &
# The first connection on a fresh Intel runner can hang for a minute.
for at in $site/mac/helper.mjs http://localhost:8791/_mock/state; do for i in $(seq 40); do curl -fs -m 3 -o /dev/null "$at" && break; sleep 1; done; done
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$HOME/Library/LaunchAgents/com.samrgray.ligature.helper.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Label</key><string>com.samrgray.ligature.helper</string>
<key>ProgramArguments</key><array><string>/bin/sleep</string><string>9999</string></array><key>RunAtLoad</key><true/></dict></plist>
PLIST
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.samrgray.ligature.helper.plist"
A="$HOME/Library/Messages/Attachments"
sudo mkdir -p "$A/ab" && sudo chown -R "$(id -u)" "$HOME/Library/Messages"
sudo /bin/sh -c "base64 -d > '$A/Screenshot 1.png'" <<< 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg=='
sudo dd if=/dev/urandom of="$A/ab/big é.mov" bs=1m count=45 2>/dev/null
sudo ln -s /etc/passwd "$A/link"; sudo ln -s /etc "$A/dir"
echo secret | sudo tee "$HOME/Library/Messages/chat.db" >/dev/null
sudo chown -R "$(id -u)" "$HOME/Library/Messages"
curl -s -X POST -H 'authorization: Bearer mock-beeper' -d '{"text":"hi"}' http://localhost:8791/v1/chats/im-ava/messages >/dev/null
chmod 000 "$A"

echo "--- setup, before allowing"
(bash /tmp/site/mac/attachments.sh >/tmp/setup.log 2>&1; echo "exit $?" >>/tmp/setup.log) &
for i in $(seq 90); do grep -q 'Waiting\|exit' /tmp/setup.log && break; sleep 1; done
is "refused before it’s allowed" "$(ask '?')" "NO EPERM*"
is "a photo is refused too" "$(ask "$A/Screenshot 1.png")" "NO EPERM*"

echo "--- allowed"
chmod 700 "$A"
for i in $(seq 60); do grep -q exit /tmp/setup.log && break; sleep 1; done
cat /tmp/setup.log
is "setup noticed by itself and a photo loaded" "$(tail -2 /tmp/setup.log | tr '\n' ' ')" "It loaded.*exit 0*"
is "allowed" "$(ask '?')" "OK 0*"
is "photo" "$(ask "$A/Screenshot 1.png")" "OK 79 79"
is "45 MB video" "$(ask "$A/ab/big é.mov")" "OK 47185920 47185920"
is "missing" "$(ask "$A/none.png")" "NO ENOENT*"
is "Messages’ database" "$(ask "$HOME/Library/Messages/chat.db")" "NO ELSEWHERE*"
is "database by .." "$(ask "$A/../chat.db")" "NO ELSEWHERE*"
is "link out" "$(ask "$A/link")" "NO *"
is "folder link out" "$(ask "$A/dir/passwd")" "NO *"
is "a folder" "$(ask "$A/ab")" "NO ELSEWHERE*"
is "elsewhere" "$(ask /etc/passwd)" "NO ELSEWHERE*"
is "elsewhere, missing" "$(ask /etc/none)" "NO ELSEWHERE*"
s=$(date +%s); for i in $(seq 25); do r="$(ask "$A/Screenshot 1.png")"; [ "$r" = "OK 79 79" ] || { echo "FAIL request $i: $r"; bad=1; }; done; took=$(($(date +%s) - s))
is "25 in a row take under 15 s ($took)" "$((took < 15))" 1

echo "--- run again, and update the helper: the permission must stay"
before="$(stat -f '%i %m' "$HOME/Applications/Ligatures Attachments.app/Contents/MacOS/reader")"
bash /tmp/site/mac/attachments.sh | tail -2
bash /tmp/site/mac/update.sh
is "program untouched" "$(stat -f '%i %m' "$HOME/Applications/Ligatures Attachments.app/Contents/MacOS/reader")" "$before"
is "still allowed" "$(ask '?')" "OK 0*"

echo "--- what it is"
app="$HOME/Applications/Ligatures Attachments.app"
codesign -dvv -r- "$app" 2>&1 | grep -E "Identifier|flags|designated"
is "hardened runtime" "$(codesign -dv "$app" 2>&1 | grep -c 'adhoc,runtime')" 1
# macOS gives permissions by the “responsible” program: that must be this one, not the one asking.
"$DIR/node/bin/node" -e 'require("net").createConnection(process.argv[1]); setTimeout(() => process.exit(), 8000)' "$DIR/attachments.sock" &
sleep 2
pid="$(pgrep -f 'Ligatures Attachments.app/Contents/MacOS/reader' | head -1)"
sudo launchctl procinfo "$pid" 2>/dev/null | grep -i responsible
is "responsible for itself" "$(sudo launchctl procinfo "$pid" 2>/dev/null | grep -i 'responsible pid')" "*$pid*"
# The same program, made to try what it never should, once it’s locked itself in.
sed 's|^  if (strcmp(want, "?") == 0) {|  { int k = socket(2, 1, 0); char p[9999]; snprintf(p, sizeof p, "%s/../chat.db", folder); char a[200]; struct { unsigned char l, f; unsigned short port; unsigned ip; char z[8]; } to = {16, 2, 0x1723, 0x0100007f, {0}}; int c = connect(k, (struct sockaddr *)\&to, 16); put(a, snprintf(a, 200, "db %d passwd %d net %d write %d\\n", open(p, 0), open("/etc/passwd", 0), c, open("/tmp/made", O_CREAT\|O_WRONLY, 0600))); return 0; }\n&|' mac-reader/reader.c > /tmp/probe.c
clang -w /tmp/probe.c -o /tmp/probe
probe="$(python3 - <<'PY'
import socket, subprocess
a, b = socket.socketpair(); p = subprocess.Popen(['/tmp/probe'], stdin=b, stdout=b); b.close(); a.send(b'?\n'); print(a.recv(200).decode())
PY
)"
is "locked in by macOS" "$probe" "db -1 passwd -1 net -1 write -1*"

echo "--- off"
bash /tmp/site/mac/attachments.sh off
is "gone" "$(ask '?')" "E*"
exit $bad
