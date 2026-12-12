@echo off
net session >nul 2>&1
if errorlevel 1 (
 echo Right-click this file and choose Run as administrator.
 pause
 exit /b 1
)
netsh advfirewall firewall delete rule name="VoteLedger hotspot TCP 3000" >nul 2>&1
netsh advfirewall firewall add rule name="VoteLedger hotspot TCP 3000" dir=in action=allow protocol=TCP localport=3000 remoteip=LocalSubnet profile=any
pause
