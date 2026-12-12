@echo off
setlocal
cd /d "%~dp0"
set "VOTELEDGER_PYTHON=%CD%\runtime\python\python.exe"
"runtime\node\node.exe" scripts/test-all.mjs
set "VOTELEDGER_TEST_EXIT=%ERRORLEVEL%"
if not "%VOTELEDGER_TEST_EXIT%"=="0" echo Test run failed. See the error above.
pause
exit /b %VOTELEDGER_TEST_EXIT%
