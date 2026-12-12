@echo off
setlocal
cd /d "%~dp0"
set NEXT_TELEMETRY_DISABLED=1
"runtime\node\node.exe" "node_modules\next\dist\bin\next" build --webpack
if errorlevel 1 exit /b 1
"runtime\node\node.exe" "scripts\stage-web.mjs"
