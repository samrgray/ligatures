#!/bin/bash
# Builds “Ligatures Attachments.app” for Intel and Apple silicon, on a Mac: bash build.sh OUT
# The workflow mac-reader.yml runs this and tests the result; what it makes is kept in
# public/mac/attachments.tar.gz. A new build needs the macOS permission given again (see reader.c).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
app="$1/Ligatures Attachments.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp "$here/Info.plist" "$app/Contents/Info.plist"
clang -std=c17 -O2 -Wall -Wextra -Werror -Wno-deprecated-declarations -arch x86_64 -arch arm64 -mmacosx-version-min=12.0 "$here/reader.c" -o "$app/Contents/MacOS/reader"
# The hardened runtime stops other programs from putting code of their own into this one.
codesign --force --sign - --options runtime "$app"
codesign --verify --strict --verbose "$app"
tar -czf "$1/attachments.tar.gz" -C "$1" "Ligatures Attachments.app"
