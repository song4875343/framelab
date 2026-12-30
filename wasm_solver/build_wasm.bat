@echo off
cd /d "%~dp0"
set RUSTFLAGS=-C target-feature=+simd128
cargo build --target wasm32-unknown-unknown --release
if errorlevel 1 exit /b %errorlevel%
if not exist "..\faer_wasm" mkdir "..\faer_wasm"
copy /Y "target\wasm32-unknown-unknown\release\framelab_faer_wasm.wasm" "..\faer_wasm\framelab_faer_wasm.wasm"
python -c "import base64; b=base64.b64encode(open(r'..\faer_wasm\framelab_faer_wasm.wasm','rb').read()).decode('ascii'); open(r'..\faer_wasm\framelab_faer_wasm.b64.js','w').write('/* Auto-generated from wasm_solver/src/lib.rs */\n(function(g){g.__FRAMELAB_FAER_WASM_B64__=\"'+b+'\";})(typeof globalThis!==\"undefined\"?globalThis:this);\n')"
echo Built faer_wasm\framelab_faer_wasm.wasm and .b64.js OK
