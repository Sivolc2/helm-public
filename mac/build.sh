#!/usr/bin/env bash
# Build Helm.app and install it to ~/Applications.   ./mac/build.sh
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(cd .. && pwd)
B=build/Helm.app/Contents
rm -rf build && mkdir -p "$B/MacOS" "$B/Resources" build/Helm.iconset
swiftc -O Helm.swift -o "$B/MacOS/Helm" -framework Cocoa -framework WebKit -framework UserNotifications
swift icon.swift build/icon.png 1024
for s in 16 32 128 256 512; do
  sips -z $s $s build/icon.png --out build/Helm.iconset/icon_${s}x${s}.png >/dev/null
  sips -z $((s*2)) $((s*2)) build/icon.png --out build/Helm.iconset/icon_${s}x${s}@2x.png >/dev/null
done
iconutil -c icns build/Helm.iconset -o "$B/Resources/Helm.icns"
cat > "$B/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Helm</string>
  <key>CFBundleDisplayName</key><string>Helm</string>
  <key>CFBundleIdentifier</key><string>local.helm.app</string>
  <key>CFBundleExecutable</key><string>Helm</string>
  <key>CFBundleIconFile</key><string>Helm</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>HelmRoot</key><string>$ROOT</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
codesign --force --sign - build/Helm.app >/dev/null 2>&1 || true
mkdir -p ~/Applications
rm -rf ~/Applications/Helm.app && cp -R build/Helm.app ~/Applications/
echo "installed ~/Applications/Helm.app"
