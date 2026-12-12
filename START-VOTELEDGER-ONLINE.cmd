@echo off
setlocal
cd /d "%~dp0"
if not exist "runtime\node\node.exe" (
  echo Bundled Node runtime missing. Extract the complete package.
  pause
  exit /b 1
)
"runtime\node\node.exe" "scripts\launch.mjs" --online
if errorlevel 1 pause
