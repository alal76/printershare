REM Beta test version v1.3.0
@echo off
REM ═══════════════════════════════════════════════════════════════════════════
REM  client-windows.bat  —  Connect a Windows client to printershare
REM
REM  Usage: Double-click, or in an Admin command prompt:
REM           client-windows.bat <SERVER_IP>
REM
REM  Purpose: interactive menu for Windows clients:
REM    1  map the Samba share \\SERVER\Scans as drive Z: (persistent)
REM    2  add a printer: first tries the portal's generated PowerShell
REM       installer (/api/v1/setup/printers/NAME/install.ps1, which picks
REM       the right driver); if that is unreachable (e.g. portal login
REM       required) it falls back to the built-in "Microsoft PS Class
REM       Driver" on an IPP port http://SERVER:631/printers/NAME
REM    3  USB/IP client instructions (usbipkit / usbip-win)
REM    4  open the portal in the default browser
REM
REM  Environment variables: none read; SERVER_IP, SMB_USER, SMB_PASS,
REM  PNAME and CHOICE are set locally (setlocal) from the prompts.
REM  PNAME is passed to PowerShell through the environment ($env:PNAME)
REM  rather than pasted into the command text.
REM
REM  Exit codes: 0 when quitting via Q.
REM
REM  Side effects: deletes any existing Z: mapping before re-mapping it;
REM  Windows may remember the Samba credentials; the printer step
REM  downloads printershare-setup.ps1 to TEMP and runs it with
REM  ExecutionPolicy Bypass (only use this against your own server);
REM  Add-PrinterDriver/Add-Printer need an elevated (Admin) prompt.
REM  Default Samba credentials offered (scanner / scanner123) are the
REM  legacy demo values - enter the ones configured on your server.
REM ═══════════════════════════════════════════════════════════════════════════
setlocal EnableDelayedExpansion

if "%~1"=="" (
    set /p SERVER_IP="Enter server IP address: "
) else (
    set SERVER_IP=%~1
)

:MENU
cls
echo.
echo  printershare Client  ^|  Server: %SERVER_IP%
echo  ──────────────────────────────────────────────
echo   1. Map Samba share as drive Z:
echo   2. Add IPP network printer
echo   3. USB/IP instructions
echo   4. Open Scanner web UI in browser
echo   Q. Quit
echo.
set /p CHOICE="Choice: "

if /i "%CHOICE%"=="1" goto SMB
if /i "%CHOICE%"=="2" goto PRINTER
if /i "%CHOICE%"=="3" goto USBIP
if /i "%CHOICE%"=="4" goto BROWSER
if /i "%CHOICE%"=="Q" goto END
goto MENU

:SMB
echo.
set /p SMB_USER="Samba username [scanner]: "
if "!SMB_USER!"=="" set SMB_USER=scanner
set /p SMB_PASS="Samba password [scanner123]: "
if "!SMB_PASS!"=="" set SMB_PASS=scanner123
net use Z: /delete >nul 2>&1
net use Z: "\\%SERVER_IP%\Scans" "!SMB_PASS!" /user:"!SMB_USER!" /persistent:yes
if %ERRORLEVEL%==0 ( echo =^> Drive Z: mapped. & explorer Z: ) else ( echo ERROR: check IP/credentials. )
pause & goto MENU

:PRINTER
echo.
echo  Easiest: open http://%SERVER_IP%/setup and download the Windows installer
echo  for your printer (Drivers ^& setup page).
echo.
set /p PNAME="CUPS printer queue name (see http://%SERVER_IP%:631/printers/): "
echo =^> Trying the portal's generated installer...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop'; $f=Join-Path $env:TEMP 'printershare-setup.ps1';" ^
  "try { Invoke-WebRequest -UseBasicParsing -Uri ('http://%SERVER_IP%/api/v1/setup/printers/' + $env:PNAME + '/install.ps1') -OutFile $f; & $f; exit $LASTEXITCODE }" ^
  "catch { Write-Host 'Installer not reachable (login required?) - adding with the generic PostScript driver.';" ^
  "  $url = 'http://%SERVER_IP%:631/printers/' + $env:PNAME;" ^
  "  if (-not (Get-PrinterDriver -Name 'Microsoft PS Class Driver' -ErrorAction SilentlyContinue)) { Add-PrinterDriver -Name 'Microsoft PS Class Driver' };" ^
  "  Add-Printer -Name ('PS-' + $env:PNAME) -DriverName 'Microsoft PS Class Driver' -PortName $url;" ^
  "  Write-Host ('Printer PS-' + $env:PNAME + ' added.') }"
pause & goto MENU

:USBIP
echo.
echo  USB/IP — Two options:
echo  1. usbipkit (GUI)  https://usbipkit.com
echo     Enter server: %SERVER_IP%  then click Attach.
echo.
echo  2. usbip-win (CLI) https://github.com/cezanne/usbip-win/releases
echo     usbip.exe list -r %SERVER_IP%
echo     usbip.exe attach -r %SERVER_IP% -b ^<busid^>
echo.
pause & goto MENU

:BROWSER
start "" "http://%SERVER_IP%/"
goto MENU

:END
endlocal
exit /b 0
