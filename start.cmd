@echo off
rem digital-checkup launcher. Extra flags are passed through: -NoElevate -NoOpen -Port N -DryRun
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ps\server.ps1" %*
