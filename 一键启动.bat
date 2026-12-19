@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto :no_node

node "%~dp0launcher\cli.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" goto :fail
exit /b 0

:no_node
echo [提示] 未检测到 Node.js 环境。
echo 请先前往 https://nodejs.org/ 下载并安装 Node.js 22 LTS，完成后重新双击本脚本。
pause
exit /b 1

:fail
echo.
echo [提示] 启动未完成，退出码: %EXIT_CODE%
pause
exit /b %EXIT_CODE%
