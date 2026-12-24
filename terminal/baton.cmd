@echo off
setlocal
if "%~1"=="" goto start
set "SUB=%~1"
if /I "%SUB%"=="start" goto startsub
if /I "%SUB%"=="help" goto help
if /I "%SUB%"=="-h" goto help
if /I "%SUB%"=="--help" goto help
if /I "%SUB%"=="version" goto version
if /I "%SUB%"=="--version" goto version
if /I "%SUB%"=="-v" goto version
if /I "%SUB%"=="setup" goto setup
if /I "%SUB%"=="connect" goto connect
if /I "%SUB%"=="health" goto health
if /I "%SUB%"=="refresh" goto refresh
if /I "%SUB%"=="end" goto end
if /I "%SUB%"=="stop" goto stop
if /I "%SUB%"=="resume" goto resume
if /I "%SUB%"=="status" goto status
if /I "%SUB%"=="logs" goto logs
if /I "%SUB%"=="tools" goto tools
if /I "%SUB%"=="grill" goto grill
if /I "%SUB%"=="cli" goto cli
if /I "%SUB%"=="update" goto update
if /I "%SUB%"=="rollback" goto rollback
if /I "%SUB%"=="autostart" goto autostart
if /I "%SUB%"=="rasah" goto rasahcheck
if /I "%SUB%"=="takon" goto takon

echo Perintah tidak dikenal: %SUB%
echo.
echo Lihat daftar perintah: baton help
exit /b 1

:start
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-start.ps1" %*
exit /b %ERRORLEVEL%

:startsub
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-start.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:help
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-help.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:version
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-version.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:setup
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-setup.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:connect
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-connect.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:health
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-health.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:refresh
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-refresh.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:end
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-end.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:stop
if /I "%~2"=="hard" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-stop.ps1" -Hard %3 %4 %5 %6 %7 %8 %9
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-stop.ps1" %2 %3 %4 %5 %6 %7 %8 %9
)
exit /b %ERRORLEVEL%

:resume
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-resume.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:status
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-status.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:logs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-logs.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:tools
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-tools.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:grill
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-grill.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:cli
node "%~dp0..\scripts\baton-cli.js" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:update
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-update.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:rollback
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-rollback.ps1" %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:autostart
if /I "%~2"=="off" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-autostart.ps1" -Off %3 %4 %5 %6 %7 %8 %9
) else if /I "%~2"=="on" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-autostart.ps1" %3 %4 %5 %6 %7 %8 %9
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-autostart.ps1" %2 %3 %4 %5 %6 %7 %8 %9
)
exit /b %ERRORLEVEL%

:rasahcheck
if /I "%~2"=="takon" goto rasah
echo Perintah tidak dikenal: %*
echo.
echo Gunakan: baton rasah takon
exit /b 1

:rasah
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-takon.ps1" -NoAsk %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:takon
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\baton-takon.ps1" -Ask %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%
