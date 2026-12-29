#!/bin/bash
# Temporary. Runs one UI test of the preview: ui.sh testName appearance
set -euo pipefail
TEST_RUNNER_SHOT_DIR="$SHOTS" TEST_RUNNER_SHOT_DEVICE="$DEVICE" TEST_RUNNER_SHOT_LOOK="$2" \
  xcodebuild test-without-building -xctestrun "$XCTESTRUN" -destination "id=$UDID" \
  -parallel-testing-enabled NO -only-testing:"MemnoterUITests/ContactUsPreviewUITests/$1" 2>&1 | tee "$SHOTS/$1-$2.log"
