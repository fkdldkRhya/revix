@echo off
rem Double-click to open the menu, or run: revix-windows.cmd install
chcp 65001 >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0launcher\windows.ps1" %*
set "code=%errorlevel%"
if "%~1"=="" pause
exit /b %code%
