@echo off
setlocal
cd /d "%~dp0"
if not exist "runtime\node\node.exe" (
 echo Extract the complete portable ZIP first.
 pause
 exit /b 1
)
"runtime\node\node.exe" "scripts\launch.mjs" --lan --auto-admin
if errorlevel 1 pause
