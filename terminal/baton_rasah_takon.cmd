@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-takon.ps1" -NoAsk %*
exit /b %ERRORLEVEL%
