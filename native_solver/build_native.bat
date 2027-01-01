@echo off
cd /d "%~dp0"
cargo build --release %*
if not exist ..\backend\bin mkdir ..\backend\bin
copy /Y target\release\framelab_faer_native.dll ..\backend\bin\framelab_faer_native.dll
echo Built: backend\bin\framelab_faer_native.dll
