@echo off
setlocal EnableExtensions
set "ROOT=%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js ^>= 22 not found. Install from https://nodejs.org/ and retry.
  pause
  exit /b 1
)
set "NODE_MAJOR="
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node" 2^>nul') do set "NODE_MAJOR=%%v"
if not defined NODE_MAJOR (
  echo [ERROR] Unable to detect Node.js version.
  pause
  exit /b 1
)
if %NODE_MAJOR% LSS 22 (
  echo [ERROR] Node.js v%NODE_MAJOR% is too old. Node.js ^>= 22 is required.
  pause
  exit /b 1
)
where pnpm >nul 2>&1
if errorlevel 1 (
  echo [ERROR] pnpm not found. Run: npm install -g pnpm
  pause
  exit /b 1
)

if /i "%~1"=="--check-only" (
  node "%ROOT%scripts\local-launcher.mjs" --check-only
  exit /b %ERRORLEVEL%
)

if "%~1"=="" (
  if exist "%ROOT%scripts\local-silent.vbs" (
    start "" wscript.exe //nologo "%ROOT%scripts\local-silent.vbs"
    exit /b 0
  )
)

node "%ROOT%scripts\local-launcher.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  pause
)
exit /b %EXIT_CODE%
