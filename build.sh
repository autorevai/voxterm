#!/usr/bin/env bash
# Build AutoRev Voice-to-Text.app from source.
# Usage: ./build.sh   (produces "AutoRev Voice-to-Text.app" in this folder)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

APP="AutoRev Voice-to-Text.app"
BIN="AutoRev Voice-to-Text"

echo "==> compiling native binary"
clang main.m -fobjc-arc \
  -framework Cocoa -framework Carbon -framework ApplicationServices -framework AVFoundation \
  -o "$BIN"

echo "==> assembling app bundle"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
mv "$BIN" "$APP/Contents/MacOS/$BIN"
chmod +x "$APP/Contents/MacOS/$BIN"
[ -f AutoRev.icns ] && cp AutoRev.icns "$APP/Contents/Resources/AutoRev.icns"
cp Info.plist "$APP/Contents/Info.plist"

echo "==> ad-hoc signing (fine for your own Mac; use a Developer ID cert to distribute)"
codesign --force --sign - --timestamp=none "$APP"

echo "==> done: $APP"
echo "   Move it to /Applications, double-click it, then grant Accessibility + Microphone."
