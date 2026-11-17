@echo off
setlocal
title PC MCP - Server + Tunnel
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\run-all.ps1"
echo.
echo PC MCP has stopped.
pause
