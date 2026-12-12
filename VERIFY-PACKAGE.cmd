@echo off
setlocal
cd /d "%~dp0"
"runtime\node\node.exe" "scripts\verify-package.mjs"
pause
