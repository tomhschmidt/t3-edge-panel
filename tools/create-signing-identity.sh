#!/bin/bash
# One-time setup: a self-signed code-signing certificate for local panel builds.
# Signing every build with the same certificate keeps the app's designated requirement
# stable, so macOS keeps its microphone permission and Keychain access across rebuilds.
set -euo pipefail
name="${PANEL_SIGN_IDENTITY:-T3 Edge Panel Local Signing}"
keychain="${1:-$HOME/Library/Keychains/login.keychain-db}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# macOS ties microphone access to the exact build, not the certificate, unless the certificate is trusted
# for code signing. Trusting it (code signing only, this user only) asks for your login password once.
trust() {
  if security find-identity -v -p codesigning "$keychain" 2>/dev/null | grep -q "\"$name\""; then return; fi
  security find-certificate -c "$name" -p "$keychain" >"$work/trusted.pem"
  echo "Trusting \"$name\" for code signing. macOS asks for your password." >&2
  security add-trusted-cert -r trustRoot -p codeSign -k "$keychain" "$work/trusted.pem"
}
if security find-certificate -c "$name" "$keychain" >/dev/null 2>&1; then
  trust
  echo "\"$name\" already exists in $keychain and is trusted for code signing."
  exit 0
fi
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
trust
echo "Created \"$name\" in $keychain. Rebuild with tools/build-app.sh to use it."
