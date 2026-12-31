@echo off
rem 纸序 launcher: clears ELECTRON_RUN_AS_NODE and starts the bundled Electron runtime.
rem --no-sandbox is required on the acceptance host (Electron 39 exits 0x80000003 without it).
setlocal
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
if not exist "node_modules\electron\dist\electron.exe" (
  echo Electron runtime not found. Run: npm.cmd install
  pause
  exit /b 1
)
start "" "node_modules\electron\dist\electron.exe" --no-sandbox "%~dp0." %*
endlocal