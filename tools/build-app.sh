#!/bin/bash
set -euo pipefail
source_dir="$(cd "$(dirname "$0")/.." && pwd)"
bundle="${1:?Supply the absolute destination for T3 Edge Panel.app}"
release="$(cat "$source_dir/.nvmrc")"
nvm_node="${NVM_DIR:-$HOME/.nvm}/versions/node/v$release/bin/node"
node_runtime="${PANEL_NODE_RUNTIME:-$nvm_node}"
if [[ -z "${PANEL_NODE_RUNTIME:-}" && ! -x "$node_runtime" ]]; then
  node_runtime="$(command -v node || true)"
fi
if [[ ! -x "$node_runtime" ]] || [[ "$("$node_runtime" -p 'process.version + "/" + process.arch')" != "v$release/arm64" ]]; then
  echo "Set PANEL_NODE_RUNTIME to the Node $release arm64 distribution's bin/node." >&2
  exit 1
fi
node_runtime="$(realpath "$node_runtime")"
node_license="$(dirname "$node_runtime")/../LICENSE"
if [[ ! -r "$node_license" ]]; then
  echo "Missing Node distribution license: $node_license" >&2
  exit 1
fi
non_system_libs="$(otool -L "$node_runtime" | awk 'NR > 1 && $1 !~ /^\/(System\/Library|usr\/lib)\// { print $1 }')"
if [[ -n "$non_system_libs" ]]; then
  echo "Use the standalone Node distribution; this runtime links to $non_system_libs" >&2
  exit 1
fi
"$source_dir/native/build.sh" "$bundle"
resources="$bundle/Contents/Resources"
mkdir -p "$resources/backend" "$resources/ui" "$resources/licenses"
cp -L "$node_runtime" "$resources/node"
cp "$source_dir"/backend/{backend,model,rpc,panel-host,speech,identity,creation,interrupt,questions,proposed-plan,queued,usage-limits,usage-codex,usage-claude,usage-gemini}.mjs "$resources/backend/"
ditto "$source_dir/ui" "$resources/ui"
cp "$source_dir/licenses/T3.txt" "$resources/licenses/T3.txt"
cp "$node_license" "$resources/licenses/Node.txt"
codesign --force --sign - --identifier local.t3panel.app --entitlements "$source_dir/native/entitlements.plist" "$bundle"
codesign --verify --deep --strict "$bundle"
