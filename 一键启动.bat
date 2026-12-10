@chcp 65001 >nul
@echo off
setlocal EnableExtensions
cd /d "%~dp0"
echo === 课程笔记工厂 (course-notes) Windows 一键启动 ===

where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 Node.js（需要 ^>= 22）。请安装 https://nodejs.org/ 或执行 winget install OpenJS.NodeJS.LTS 后重试。
  pause & exit /b 1
)
set "NODE_MAJOR="
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node" 2^>nul') do set "NODE_MAJOR=%%v"
if not defined NODE_MAJOR (
  echo [错误] 无法解析 Node.js 版本号，请确认 Node.js 22+ 安装完整后重试。
  pause & exit /b 1
)
if %NODE_MAJOR% LSS 22 (
  echo [错误] Node.js 版本过低（v%NODE_MAJOR%.x，需要 ^>= 22）。请升级后重试：https://nodejs.org/
  pause & exit /b 1
)
where pnpm >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 pnpm。请在 PowerShell 执行：npm install -g pnpm 或 corepack enable 后重试。
  pause & exit /b 1
)
for /f "delims=" %%v in ('node -v') do set "NODE_VER=%%v"
for /f "delims=" %%v in ('pnpm -v') do set "PNPM_VER=%%v"
echo [环境检查通过] Node %NODE_VER% / pnpm %PNPM_VER%
if /i "%~1"=="--check-only" (echo [自检通过] 环境就绪。 & exit /b 0)

if not exist "node_modules" (
  echo [1/3] 正在安装项目依赖...
  call pnpm install
  if errorlevel 1 (echo [错误] 依赖安装失败，请检查网络或镜像源。 & pause & exit /b 1)
) else (echo [1/3] 依赖已就绪，跳过安装。)

set "NEED_BUILD=0"
if not exist "packages\core\dist\index.js" set "NEED_BUILD=1"
if not exist "packages\web\.next\BUILD_ID" set "NEED_BUILD=1"
if "%NEED_BUILD%"=="0" (
  node -e "const fs=require('fs'),p=require('path'),b=fs.statSync('packages/web/.next/BUILD_ID').mtimeMs;const w=d=>fs.existsSync(d)&&fs.readdirSync(d,{withFileTypes:true}).some(e=>{const f=p.join(d,e.name);return e.isDirectory()?w(f):fs.statSync(f).mtimeMs>b});process.exit(['packages/core/src','packages/cli/src','packages/web/src'].some(w)?1:0)"
  if errorlevel 1 set "NEED_BUILD=1"
)
if "%NEED_BUILD%"=="1" (
  echo [2/3] 正在构建 core / cli / web 最新生产产物...
  call pnpm build
  if errorlevel 1 (echo [错误] 构建失败，请查看上方日志。 & pause & exit /b 1)
) else (echo [2/3] 生产产物为最新，跳过重复构建。)

curl.exe -fsS http://127.0.0.1:3000/api/health >nul 2>&1
if not errorlevel 1 (
  echo [3/3] 课程笔记工厂服务已在 http://localhost:3000 运行，正在打开浏览器...
  start "" http://localhost:3000
  pause & exit /b 0
)

set "PORT_PID="
for /f "tokens=5" %%p in ('netstat -ano 2^>nul ^| findstr /R /C:":3000 .*LISTENING"') do set "PORT_PID=%%p"
if defined PORT_PID (
  echo [错误] 端口 3000 已被其他程序占用（PID=%PORT_PID%），请先关闭占用程序后再启动。
  pause & exit /b 1
)

echo [3/3] 正在后台启动本地服务 http://localhost:3000 ...
start "CourseNotes Server" /min cmd /c "cd /d "%~dp0" && pnpm --filter @course-notes/web start"
set /a WAIT_SEC=0
:wait_loop
curl.exe -fsS http://127.0.0.1:3000/api/health >nul 2>&1
if not errorlevel 1 goto ready
set /a WAIT_SEC+=1
if %WAIT_SEC% GEQ 45 (echo [错误] 等待服务启动超时（45秒），请查看最小化窗口日志。 & pause & exit /b 1)
timeout /t 1 /nobreak >nul
goto wait_loop

:ready
echo [启动成功] 服务已就绪：http://localhost:3000（内置示例课免 Key 体验；关闭 "CourseNotes Server" 窗口即可停止）
start "" http://localhost:3000
pause & exit /b 0
