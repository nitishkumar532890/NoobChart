#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(cat "$ROOT/VERSION" | tr -d '[:space:]')"
WIN_SRC="$ROOT/desktop/windows"
OUT_DIR="$ROOT/desktop/build"
GO_BIN="${GO_BIN:-/tmp/go-toolchain/go/bin/go}"
GOPATH_DIR="${GOPATH_DIR:-/tmp/go-path}"

if [ ! -x "$GO_BIN" ]; then
  if command -v go >/dev/null 2>&1; then
    GO_BIN="$(command -v go)"
  else
    mkdir -p /tmp/go-toolchain
    curl -sSL https://go.dev/dl/go1.23.6.darwin-amd64.tar.gz | tar -xz -C /tmp/go-toolchain
    GO_BIN="/tmp/go-toolchain/go/bin/go"
  fi
fi

mkdir -p "$OUT_DIR" "$GOPATH_DIR"
export GOPATH="$GOPATH_DIR"
export PATH="$(dirname "$GO_BIN"):$GOPATH/bin:$PATH"

# Build multi-resolution Windows .ico (16/32/48/256) from brand/noobchart-logo.png
TMP_ICO_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_ICO_DIR"' EXIT
for sz in 16 32 48 256; do
  sips -z "$sz" "$sz" "$ROOT/brand/noobchart-logo.png" --out "$TMP_ICO_DIR/icon_${sz}.png" >/dev/null
done

node -e "
const fs = require('fs');
const sizes = [16, 32, 48, 256];
const imgs = sizes.map((sz) => ({ sz, buf: fs.readFileSync('$TMP_ICO_DIR/icon_' + sz + '.png') }));
const header = Buffer.alloc(6 + imgs.length * 16);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(imgs.length, 4);
let offset = header.length;
imgs.forEach((im, i) => {
  const pos = 6 + i * 16;
  header.writeUInt8(im.sz === 256 ? 0 : im.sz, pos);
  header.writeUInt8(im.sz === 256 ? 0 : im.sz, pos + 1);
  header.writeUInt8(0, pos + 2);
  header.writeUInt8(0, pos + 3);
  header.writeUInt16LE(1, pos + 4);
  header.writeUInt16LE(32, pos + 6);
  header.writeUInt32LE(im.buf.length, pos + 8);
  header.writeUInt32LE(offset, pos + 12);
  offset += im.buf.length;
});
fs.writeFileSync('$WIN_SRC/app.ico', Buffer.concat([header, ...imgs.map((x) => x.buf)]));
"

# Embed icon resource (.syso) cleanly if rsrc is available / installable
if [ ! -x "$GOPATH/bin/rsrc" ]; then
  go install github.com/akavel/rsrc@latest >/dev/null 2>&1 || true
fi
if [ -x "$GOPATH/bin/rsrc" ]; then
  "$GOPATH/bin/rsrc" -arch amd64 -ico "$WIN_SRC/app.ico" -o "$WIN_SRC/rsrc_windows_amd64.syso"
fi

# Update version constant inside main.go to match VERSION
sed -i '' "s/appVersion *= *\".*\"/appVersion = \"${VERSION}\"/" "$WIN_SRC/main.go"
sed -i '' "s/const version = \"v\.[0-9.]*\";/const version = \"${VERSION}\";/" "$WIN_SRC/main.go"

cd "$WIN_SRC"
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 "$GO_BIN" mod tidy
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 "$GO_BIN" build -ldflags="-H=windowsgui -s -w" -o "$OUT_DIR/NoobChart.exe" .

# Also generate downloadable archives for website hosting
rm -f "$OUT_DIR/NoobChart-Windows-x64.exe" "$OUT_DIR/NoobChart-Windows-x64.zip"
cp "$OUT_DIR/NoobChart.exe" "$OUT_DIR/NoobChart-Windows-x64.exe"
(cd "$OUT_DIR" && zip -q -r "NoobChart-Windows-x64.zip" "NoobChart.exe")

echo "Built $VERSION Windows x86_64 app:"
file "$OUT_DIR/NoobChart-Windows-x64.exe"
ls -lh "$OUT_DIR/NoobChart-Windows-x64.exe" "$OUT_DIR/NoobChart-Windows-x64.zip"
