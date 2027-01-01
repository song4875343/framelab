#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
cargo build --release "$@"
mkdir -p ../backend/bin
if [ -f target/release/libframelab_faer_native.so ]; then
  cp target/release/libframelab_faer_native.so ../backend/bin/
  echo "Built: backend/bin/libframelab_faer_native.so"
elif [ -f target/release/libframelab_faer_native.dylib ]; then
  cp target/release/libframelab_faer_native.dylib ../backend/bin/
  echo "Built: backend/bin/libframelab_faer_native.dylib"
fi
