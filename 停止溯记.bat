@echo off
setlocal EnableExtensions
set "ROOT=%~dp0"
where node >nul 2>&1
if not errorlevel 1 (
  if exist "%ROOT%scripts\local-launcher.mjs" (
    node "%ROOT%scripts\local-launcher.mjs" --stop
    exit /b %ERRORLEVEL%
  )
)
echo [ERROR] Node.js or scripts\local-launcher.mjs not found. Cannot verify server PID safely.
exit /b 1
