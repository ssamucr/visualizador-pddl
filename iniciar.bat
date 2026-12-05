@echo off
title Visualizador PDDL
cd /d "%~dp0"
where node >/dev/null 2>nul
if errorlevel 1 (
  echo No se encontro Node.js. Instalalo desde https://nodejs.org
  echo o abre public\index.html directamente en Chrome o Edge.
  pause
  exit /b 1
)
node server.js %* --open
pause
