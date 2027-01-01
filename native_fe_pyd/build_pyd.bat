@echo off
rem Build and install FrameLab Rust PyO3 extension (framelab_fe_rs.pyd) into .venv
rem Requires: Rust toolchain (cargo/rustc) + maturin + C++ Build Tools (MSVC on Windows)
cd /d %~dp0

where maturin >nul 2>nul
if errorlevel 1 (
  echo [ERROR] 'maturin' not found on PATH. Install with: uv tool install maturin
  exit /b 1
)

maturin build --release --interpreter "%~dp0..\.venv\Scripts\python.exe"
if errorlevel 1 (
  echo [ERROR] maturin build failed.
  exit /b 1
)

for %%f in ("%~dp0target\wheels\framelab_fe_rs-*.whl") do (
  uv pip install --reinstall "%%f"
  if errorlevel 1 exit /b 1
)
echo [OK] framelab_fe_rs installed into .venv
