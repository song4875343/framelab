#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
RUSTFLAGS="-C target-feature=+simd128" cargo build --target wasm32-unknown-unknown --release
mkdir -p ../faer_wasm
cp target/wasm32-unknown-unknown/release/framelab_faer_wasm.wasm ../faer_wasm/framelab_faer_wasm.wasm
python3 -c 'import base64; b=base64.b64encode(open("../faer_wasm/framelab_faer_wasm.wasm","rb").read()).decode("ascii"); open("../faer_wasm/framelab_faer_wasm.b64.js","w").write("/* Auto-generated from wasm_solver/src/lib.rs */\n(function(g){g.__FRAMELAB_FAER_WASM_B64__=\""+b+"\";})(typeof globalThis!==\"undefined\"?globalThis:this);\n")'
ls -lh ../faer_wasm/framelab_faer_wasm.wasm ../faer_wasm/framelab_faer_wasm.b64.js
