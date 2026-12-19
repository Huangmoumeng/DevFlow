@echo off
setlocal
chcp 65001 >nul
title DevFlow
if /i "%~1"=="--check" set "DEVFLOW_LAUNCH_CHECK=1"
cd /d "%~dp0" || goto error
where node.exe >nul 2>&1 || goto missing
where npm.cmd >nul 2>&1 || goto missing
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" || goto missing
if not exist "node_modules\.bin\vite.cmd" set "INSTALL_DEVFLOW=1"
if not exist "node_modules\quickjs-emscripten\package.json" set "INSTALL_DEVFLOW=1"
if defined INSTALL_DEVFLOW (
  echo 正在安装 DevFlow 依赖，请稍候...
  call npm.cmd ci --include=dev --no-audit --no-fund
  if errorlevel 1 goto error
)
node scripts\local.mjs
if errorlevel 1 goto error
exit /b 0

:missing
echo 请先安装 Node.js 24 或更新版本及 npm，再重新打开此脚本。
goto failed

:error
echo 启动失败。请查看上方提示，并确认没有其他 DevFlow 实例正在运行。
:failed
if "%DEVFLOW_LAUNCH_CHECK%"=="1" exit /b 1
pause
exit /b 1
