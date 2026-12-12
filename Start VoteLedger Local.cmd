@echo off
setlocal
cd /d "%~dp0"
if not exist "runtime\node\node.exe" (
  echo The bundled Node runtime is missing. Extract the complete portable ZIP first.
  pause
  exit /b 1
)
"runtime\node\node.exe" "scripts\launch.mjs" --auto-admin
if errorlevel 1 pause
