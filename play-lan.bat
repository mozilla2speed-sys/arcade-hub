@echo off
chcp 65001 >nul
rem Turbo Poyga в локальной сети: запустите на компьютере, друзья откроют адрес на телефонах.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Нужен Node.js 20 или новее: https://nodejs.org
  pause
  exit /b 1
)
call npm install --include=dev
if errorlevel 1 (
  pause
  exit /b 1
)
call npm run lan
pause
