#!/bin/bash
set -euo pipefail
source_dir="$(cd "$(dirname "$0")/.." && pwd)"
bundle="${1:?Supply the absolute destination for T3 Edge Panel.app}"
node_runtime="${PANEL_NODE_RUNTIME:-$(command -v node)}"
"$source_dir/native/build.sh" "$bundle"
resources="$bundle/Contents/Resources"
mkdir -p "$resources/backend" "$resources/ui" "$resources/licenses"
cp -L "$node_runtime" "$resources/node"
for f in backend.mjs model.mjs rpc.mjs panel-host.mjs speech.mjs identity.mjs; do cp "$source_dir/backend/$f" "$resources/backend/"; done
ditto "$source_dir/ui" "$resources/ui"
cp "$source_dir/licenses/T3.txt" "$resources/licenses/T3.txt"
node_license="$(dirname "$node_runtime")/../LICENSE"
if test -f "$node_license"; then cp "$node_license" "$resources/licenses/Node.txt"; fi
codesign --force --sign - --identifier local.t3panel.app --entitlements "$source_dir/native/entitlements.plist" "$bundle"
codesign --verify --deep --strict "$bundle"
