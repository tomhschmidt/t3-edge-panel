#!/bin/bash
# One-time setup: a self-signed code-signing certificate for local panel builds.
# Signing every build with the same certificate keeps the app's designated requirement
# stable, so macOS keeps its microphone permission and Keychain access across rebuilds.
set -euo pipefail
name="${PANEL_SIGN_IDENTITY:-T3 Edge Panel Local Signing}"
keychain="${1:-$HOME/Library/Keychains/login.keychain-db}"
if security find-certificate -c "$name" "$keychain" >/dev/null 2>&1; then
  echo "\"$name\" already exists in $keychain."
  exit 0
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cat >"$work/request.cnf" <<EOF
[req]
distinguished_name = subject
x509_extensions = extensions
prompt = no
[subject]
CN = $name
[extensions]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
EOF
# /usr/bin/openssl is LibreSSL, whose PKCS#12 output macOS `security import` accepts.
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$work/request.cnf" \
  -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
password="$(/usr/bin/openssl rand -hex 16)"
/usr/bin/openssl pkcs12 -export -inkey "$work/key.pem" -in "$work/cert.pem" -name "$name" \
  -out "$work/identity.p12" -passout "pass:$password"
# -T lets codesign use the private key without a Keychain prompt on every build.
security import "$work/identity.p12" -k "$keychain" -P "$password" -T /usr/bin/codesign >/dev/null
echo "Created \"$name\" in $keychain. Rebuild with tools/build-app.sh to use it."
