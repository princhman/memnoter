#!/bin/bash
# Temporary. Runs one UI test of the preview: ui.sh testName appearance
set -euo pipefail
run() {
  TEST_RUNNER_SHOT_DIR="$SHOTS" TEST_RUNNER_SHOT_DEVICE="$DEVICE" TEST_RUNNER_SHOT_LOOK="$look" \
  xcodebuild test-without-building -xctestrun "$XCTESTRUN" -destination "id=$UDID" \
  -parallel-testing-enabled NO -only-testing:"MemnoterUITests/ContactUsPreviewUITests/$name" 2>&1 | tee "$SHOTS/$name-$look.log"
}
name=$1 look=$2
# A runner sometimes times out launching the app. Stills can safely be taken twice.
run || { [[ $name == testStills ]] && run; }
