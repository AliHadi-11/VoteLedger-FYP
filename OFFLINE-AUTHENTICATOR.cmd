@echo off
setlocal
cd /d "%~dp0"
"runtime\python\python.exe" "scripts\offline-authenticator.py"
pause
