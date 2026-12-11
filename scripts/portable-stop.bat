@echo off
setlocal EnableExtensions
set "ROOT=%~dp0"
if exist "%ROOT%runtime\node\node.exe" (
  if exist "%ROOT%launcher.mjs" (
    "%ROOT%runtime\node\node.exe" "%ROOT%launcher.mjs" --stop
    exit /b %ERRORLEVEL%
  )
)
echo [ERROR] Missing runtime\node\node.exe or launcher.mjs. Cannot verify server PID safely.
exit /b 1
