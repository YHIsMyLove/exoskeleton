@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
rem 离线包优先用内置 Node，开发树回退到 PATH 里的 node
set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" "%~dp0tools\start.mjs" --open
if errorlevel 1 pause
