#!/bin/zsh
set -eu
src="${0:A:h}"
app="${1:?Usage: build.sh /path/to/T3 Panel.app}"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$src/Info.plist" "$app/Contents/Info.plist"
xcrun swiftc -swift-version 5 -target arm64-apple-macos14 -O "$src"/*.swift -o "$app/Contents/MacOS/T3Panel"
