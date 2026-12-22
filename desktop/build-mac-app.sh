#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(cat "$ROOT/VERSION" | tr -d '[:space:]')"
OUT_DIR="$ROOT/desktop/build"
APP_NAME="NoobChart Worker 2.app"
# Stage outside iCloud Drive so Finder metadata cannot race the ad-hoc signature.
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/noobchart-w2.XXXXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
APP_DIR="$STAGE/$APP_NAME"
ICONSET="$STAGE/AppIcon.iconset"
mkdir -p "$OUT_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources" "$ICONSET"

# 1. Build crisp multi-res .icns icon from brand/noobchart-logo.png
LOGO="$ROOT/brand/noobchart-logo.png"
for sz in 16 32 128 256 512; do
  sips -z "$sz" "$sz" "$LOGO" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
  double=$((sz * 2))
  sips -z "$double" "$double" "$LOGO" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP_DIR/Contents/Resources/AppIcon.icns"

# 2. Bundle local Mac Accelerator engine script and chart providers
cp -R "$ROOT/desktop/login-assets" "$APP_DIR/Contents/Resources/"
mkdir -p "$APP_DIR/Contents/Resources/fxcm"
cp "$ROOT"/desktop/fxcm/{local-transport,canonical-bars,calendar-history,altare-months,history-reader,history-store,history-cache,ranges}.mjs "$APP_DIR/Contents/Resources/fxcm/"
cp "$ROOT/desktop/fxcm-feed.mjs" "$APP_DIR/Contents/Resources/"
cp "$ROOT/desktop/mac-engine.mjs" "$APP_DIR/Contents/Resources/mac-engine.mjs"
cp "$ROOT"/desktop/macos/*.js "$APP_DIR/Contents/Resources/"
node "$ROOT/desktop/build-web-shell.mjs" "$APP_DIR/Contents/Resources/web-shell"

# Keep the same exchange calendars as the cTrader provider.
{
  echo '(() => {'
  sed 's/^export function /function /' "$ROOT/chart/market-sessions.js"
  echo 'window.__ncW2Calendar={resolveSymbolSession,getMarketCalendarWindows,computeCurrentMarketStatus,computeSessionBarBucket,isContiguousSessionBar};})();'
} > "$APP_DIR/Contents/Resources/market-sessions.js"

# 3. Compile native Intel x86_64 macOS Swift binary
cp "$ROOT/desktop/macos/NoobChartApp.swift" "$STAGE/main.swift"
swiftc -O -target x86_64-apple-macosx13.0 \
  -framework Cocoa -framework WebKit \
  "$STAGE/main.swift" \
  -o "$APP_DIR/Contents/MacOS/NoobChart"

# 4. Write Info.plist
cat > "$APP_DIR/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>NoobChart</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.noobchart.desktop.worker2</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>NoobChart Worker 2</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key>
      <string>com.noobchart.desktop.worker2.auth</string>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>noobchart</string>
      </array>
    </dict>
  </array>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
EOF

xattr -cr "$APP_DIR"
codesign --force --sign - "$APP_DIR"
codesign --verify --strict "$APP_DIR"
ditto -c -k --keepParent --norsrc "$APP_DIR" "$OUT_DIR/NoobChart-Worker2-Intel.zip"
rm -rf "$OUT_DIR/$APP_NAME"
ditto --norsrc "$APP_DIR" "$OUT_DIR/$APP_NAME"
codesign --verify "$OUT_DIR/$APP_NAME"
echo "Built $VERSION at $OUT_DIR/$APP_NAME"
file "$OUT_DIR/$APP_NAME/Contents/MacOS/NoobChart"
