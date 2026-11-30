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
cp "$source_dir"/backend/{backend,model,rpc,panel-host,speech,identity,creation,interrupt,triage,thread-lifecycle,questions,proposed-plan,queued,plan,command-output,usage-limits,usage-codex,usage-claude,usage-gemini,subagent-controls,limit-recovery,thread-settings,changes,checkpoints,pull-requests,working-status,attachments,context-usage,composer-helpers,workspace-tools,search}.mjs "$resources/backend/"
ditto "$source_dir/ui" "$resources/ui"
cp "$source_dir/licenses/T3.txt" "$resources/licenses/T3.txt"
cp "$node_license" "$resources/licenses/Node.txt"
# The panel keeps its microphone permission across rebuilds when it is signed with the same trusted certificate:
# an Apple Development certificate (free with an Apple ID in Xcode → Settings → Accounts) or the local one
# from tools/create-signing-identity.sh. Saved sessions are read by Contents/Helpers/T3PanelSessions, whose
# code native/build.sh reuses, so its Keychain access lasts with either certificate. An Apple team keeps it
# even when the helper changes. Set PANEL_SIGN_IDENTITY to choose a certificate by name.
identity="${PANEL_SIGN_IDENTITY:-}"
leaf=""
if [[ -z "$identity" ]]; then
  # The first valid Apple Development identity, by hash, so an expired one with the same name is skipped.
  apple="$(security find-identity -v -p codesigning 2>/dev/null | awk -F'"' '/"Apple Development: / { split($1, f, " "); print f[2] "|" $2; exit }' || true)"
  if [[ -n "$apple" ]]; then leaf="${apple%%|*}"; identity="${apple#*|}"; fi
fi
identity="${identity:-T3 Edge Panel Local Signing}"
[[ -n "$leaf" ]] || leaf="$(security find-certificate -c "$identity" -Z 2>/dev/null | awk '/SHA-1 hash:/ { print $3; exit }' || true)"
if [[ -n "$leaf" ]] && ! security find-identity -v -p codesigning 2>/dev/null | grep -qi "$leaf"; then
  # An untrusted certificate keeps Keychain access, but macOS then ties microphone access to each build.
  echo "\"$identity\" is not trusted for code signing: macOS will ask for microphone access after each rebuild." >&2
  echo "Run tools/create-signing-identity.sh once to trust it." >&2
fi
helper="$bundle/Contents/Helpers/T3PanelSessions"
sign() { # identifier, code, then further codesign options
  codesign --force --sign "${leaf:--}" --identifier "$1" --timestamp=none "${@:3}" "$2"
}
if [[ -n "$leaf" ]]; then
  sign local.t3panel.sessions "$helper"
  team="$(codesign -dv "$helper" 2>&1 | awk -F= '/^TeamIdentifier=/ { print $2 }')"
  if [[ "$team" =~ ^[A-Z0-9]{10}$ ]]; then
    # Any Apple Development certificate of this team satisfies the requirement, so renewals keep access.
    signer="anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.1] and certificate leaf[subject.OU] = \"$team\""
  else
    signer="certificate leaf = H\"$leaf\""
  fi
  sign local.t3panel.sessions "$helper" -r="designated => identifier \"local.t3panel.sessions\" and $signer"
  sign local.t3panel.app "$bundle" --entitlements "$source_dir/native/entitlements.plist" \
    -r="designated => identifier \"local.t3panel.app\" and $signer"
else
  echo "Signing ad hoc: macOS will ask for microphone access again after each rebuild." >&2
  echo "Run tools/create-signing-identity.sh once, or add an Apple Development certificate, to keep it." >&2
  sign local.t3panel.sessions "$helper"
  sign local.t3panel.app "$bundle" --entitlements "$source_dir/native/entitlements.plist"
fi
codesign --verify --deep --strict "$bundle"
