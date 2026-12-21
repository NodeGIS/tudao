@echo off
chcp 65001 >nul
title 图刀 开发模式
rem 以开发模式启动 图刀。改动界面代码会自动刷新；改动 src\main 会自动重启。
cd /d "%~dp0"

where npm >nul 2>nul
if errorlevel 1 (
  echo 没有找到 Node.js，请先安装：https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo 第一次运行，正在安装依赖...
  call npm install
  if errorlevel 1 goto fail
)

if not exist "resources\models\lama.onnx" (
  echo 正在下载模型文件，约 1 GB，请稍候...
  call npm run models
  if errorlevel 1 goto fail
)

echo 正在启动 图刀 开发模式，关闭这个窗口即可退出。
call npm run dev
if errorlevel 1 goto fail
exit /b 0

:fail
echo.
echo 启动失败，请查看上面的错误信息。
pause
exit /b 1
