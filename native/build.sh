#!/bin/zsh
set -eu
src="${0:A:h}"
app="${1:?Usage: build.sh /path/to/T3 Panel.app}"
flags=(-swift-version 5 -target arm64-apple-macos14 -O)
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Helpers"
cp "$src/Info.plist" "$app/Contents/Info.plist"
xcrun swiftc $flags "$src"/*.swift -o "$app/Contents/MacOS/T3Panel"
# The Keychain helper is compiled once per version of its source and then reused. Each compile produces
# different code, and macOS ties the Keychain access the user allows the helper to its code
# (sessions/main.swift explains why the helper exists).
helper="$src/sessions/main.swift"
cache="$HOME/Library/Caches/local.t3panel.build"
compiled="$cache/T3PanelSessions-$({ cat "$helper"; print -r -- "$flags"; } | shasum -a 256 | cut -c1-16)"
if [[ ! -x "$compiled" ]]; then
  mkdir -p "$cache"
  xcrun swiftc $flags "$helper" -o "$compiled.partial"
  mv "$compiled.partial" "$compiled"
fi
cp "$compiled" "$app/Contents/Helpers/T3PanelSessions"
