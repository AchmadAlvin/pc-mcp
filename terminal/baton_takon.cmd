@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-takon.ps1" -Ask %*
exit /b %ERRORLEVEL%
