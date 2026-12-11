@echo off
setlocal EnableExtensions
set "ROOT=%~dp0"
if not exist "%ROOT%runtime\node\node.exe" (
  echo [ERROR] Missing bundled Node runtime: "%ROOT%runtime\node\node.exe"
  echo Please extract the entire ZIP archive before launching TraceNote.
  pause
  exit /b 1
)
if not exist "%ROOT%launcher.mjs" (
  echo [ERROR] Missing launcher script: "%ROOT%launcher.mjs"
  pause
  exit /b 1
)
if "%~1"=="" (
  if exist "%ROOT%app\launch-silent.vbs" (
    start "" wscript.exe //nologo "%ROOT%app\launch-silent.vbs"
    exit /b 0
  )
)
"%ROOT%runtime\node\node.exe" "%ROOT%launcher.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  pause
)
exit /b %EXIT_CODE%
