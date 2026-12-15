@echo off
setlocal
title Baton
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\baton-start.ps1"
if errorlevel 1 pause
