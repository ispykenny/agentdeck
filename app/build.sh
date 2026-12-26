#!/bin/sh
# Builds AgentDeck.app into build/.
#   SIGN_IDENTITY  codesigning identity; default: the first Developer ID / Apple Development identity in
#                  your keychain, else ad-hoc. A real identity keeps macOS permissions across rebuilds;
#                  ad-hoc builds have to be granted Accessibility again after every build.
#   VERSION        stamps the app's version (releases set it from the git tag)
set -e
cd "$(dirname "$0")/.."
APP=build/AgentDeck.app
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp app/Info.plist "$APP/Contents/"
cp app/AppIcon.icns "$APP/Contents/Resources/"
if [ -n "$VERSION" ]; then
  plutil -replace CFBundleShortVersionString -string "$VERSION" "$APP/Contents/Info.plist"
  plutil -replace CFBundleVersion -string "$VERSION" "$APP/Contents/Info.plist"
fi
swiftc -O -parse-as-library -target "$(uname -m)-apple-macos14.0" app/*.swift -o "$APP/Contents/MacOS/AgentDeck"
if [ -z "$SIGN_IDENTITY" ]; then
  SIGN_IDENTITY=$(security find-identity -v -p codesigning 2>/dev/null \
    | grep -E '"(Developer ID Application|Apple Development):' | head -1 | awk '{print $2}')
fi
codesign --remove-signature "$APP/Contents/MacOS/AgentDeck" # swiftc signs ad-hoc; start clean
# a secure timestamp is required for notarization; ad-hoc signatures can't have one
if [ -n "$SIGN_IDENTITY" ]; then TS=--timestamp; else TS=; fi
codesign --force --options runtime $TS --entitlements app/AgentDeck.entitlements --sign "${SIGN_IDENTITY:--}" "$APP" >/dev/null
echo "$APP"
