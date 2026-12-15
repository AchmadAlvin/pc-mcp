@echo off
setlocal
title Baton - Setup
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\baton-setup.ps1"
echo.
pause
