@echo off
setlocal EnableExtensions
title Stop Animus
cd /d "%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\stop.ps1"
set "EXIT_CODE=%ERRORLEVEL%"

if not defined ANIMUS_NO_PAUSE pause
exit /b %EXIT_CODE%
