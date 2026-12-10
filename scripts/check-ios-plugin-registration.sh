#!/bin/bash
# iOS 시뮬레이터에서 앱 로컬 플러그인(NativeMeasurement·NativeAudioRecorder·AppSettings) 등록 여부를 로그로 확인한다.
# 사용: scripts/check-ios-plugin-registration.sh [시뮬레이터 UDID]   (먼저 xcodebuild 로 App.app 을 빌드해 둘 것)
# 통과 = MBBridgeViewController.capacitorDidLoad() 의 "앱 로컬 플러그인 등록 완료" 로그가 나온다.
set -euo pipefail
UDID="${1:-$(xcrun simctl list devices booted | grep -oE '[0-9A-F-]{36}' | head -1)}"
APP="$(ls -dt ~/Library/Developer/Xcode/DerivedData/App-*/Build/Products/Debug-iphonesimulator/App.app | head -1)"
BID="${BUNDLE_ID:-com.looxidlabs.mindbreeze2}"
xcrun simctl terminate "$UDID" "$BID" 2>/dev/null || true
xcrun simctl install "$UDID" "$APP"
START="$(date '+%Y-%m-%d %H:%M:%S')"
xcrun simctl launch "$UDID" "$BID" >/dev/null
sleep 10
N=$(xcrun simctl spawn "$UDID" log show --start "$START" --predicate 'process == "App" AND eventMessage CONTAINS "앱 로컬 플러그인 등록 완료"' --style compact 2>/dev/null | grep -c "플러그인 등록 완료" || true)
if [ "$N" -ge 1 ]; then echo "PASS: 플러그인 등록 로그 확인"; else echo "FAIL: 플러그인이 등록되지 않았다(루트가 MBBridgeViewController 가 아닐 수 있음)"; exit 1; fi
