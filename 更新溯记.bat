@echo off
setlocal EnableExtensions
set "ROOT=%~dp0"

where git >nul 2>&1
if errorlevel 1 (
  echo [ERROR] git not found. Install Git or update using the Windows Portable ZIP instead.
  pause
  exit /b 1
)
where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js ^>= 22 not found. Install from https://nodejs.org/ and retry.
  pause
  exit /b 1
)
where pnpm >nul 2>&1
if errorlevel 1 (
  echo [ERROR] pnpm not found. Run: npm install -g pnpm
  pause
  exit /b 1
)

node "%ROOT%scripts\local-updater.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if /i not "%~1"=="--check-only" (
  if /i not "%~1"=="--no-restart" (
    echo.
    pause
  )
)
exit /b %EXIT_CODE%
