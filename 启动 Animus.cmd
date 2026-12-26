@echo off
setlocal EnableExtensions
title Animus
cd /d "%~dp0"

rem ------------------------------------------------------------
rem  Find Node.js: PATH first, then common install locations,
rem  then the Node runtime bundled with DeepSeek Harness.
rem ------------------------------------------------------------
set "NODE_EXE="
for %%N in (node.exe) do if not defined NODE_EXE set "NODE_EXE=%%~$PATH:N"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE if exist "%USERPROFILE%\scoop\apps\nodejs\current\node.exe" set "NODE_EXE=%USERPROFILE%\scoop\apps\nodejs\current\node.exe"
if not defined NODE_EXE if defined DSH_HOME for /d %%D in ("%DSH_HOME%\dsh-runtimes\*") do if not defined NODE_EXE if exist "%%~fD\dependencies\node\bin\node.exe" set "NODE_EXE=%%~fD\dependencies\node\bin\node.exe"
if not defined NODE_EXE for /d %%D in ("%USERPROFILE%\.dsh\dsh-runtimes\*") do if not defined NODE_EXE if exist "%%~fD\dependencies\node\bin\node.exe" set "NODE_EXE=%%~fD\dependencies\node\bin\node.exe"

if not defined NODE_EXE (
  echo.
  echo  [Animus] Node.js was not found.
  echo  Install Node.js 20 or newer: https://nodejs.org/
  echo  Then double-click this file again.
  echo.
  pause
  exit /b 1
)

if defined ANIMUS_DRY_RUN (
  echo Node: %NODE_EXE%
  for /f "delims=" %%V in ('"%NODE_EXE%" --version') do echo Version: %%V
  echo Root: %CD%
  exit /b 0
)

if not exist ".env" (
  copy /y ".env.example" ".env" >nul
  echo.
  echo  [Animus] Created .env from .env.example.
  echo  Fill in LLM_API_KEY, save, then double-click this file again.
  echo.
  notepad ".env"
  pause
  exit /b 1
)

findstr /r /c:"^LLM_API_KEY=..*" ".env" >nul
if errorlevel 1 (
  echo.
  echo  [Animus] LLM_API_KEY is empty in .env. Opening it for you...
  echo.
  notepad ".env"
  pause
  exit /b 1
)

rem If the server is already listening, just open the UI.
netstat -ano | findstr /r /c:":50040 .*LISTENING" >nul
if not errorlevel 1 (
  echo.
  echo  [Animus] Already running at http://127.0.0.1:50040
  echo  [Animus] It was started by an earlier window and this window will NOT stop it.
  echo  [Animus] To stop it, double-click "Stop Animus.cmd".
  echo.
  if not defined ANIMUS_NO_BROWSER start "" "http://127.0.0.1:50040"
  if not defined ANIMUS_NO_PAUSE pause
  exit /b 0
)

echo.
echo  [Animus] Waking up...
for /f "delims=" %%V in ('"%NODE_EXE%" --version') do echo  [Animus] Node %%V
echo  [Animus] http://127.0.0.1:50040
echo.

if not defined ANIMUS_NO_BROWSER start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:50040'"

"%NODE_EXE%" "src\server.js"
set "EXIT_CODE=%ERRORLEVEL%"
echo.
echo  [Animus] Server stopped ^(exit %EXIT_CODE%^).
pause
exit /b %EXIT_CODE%
