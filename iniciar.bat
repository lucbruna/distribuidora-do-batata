@echo off
title Distribuidora do Batata
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (set "PY=python") else (set "PY=py")
echo Iniciando Distribuidora do Batata...
echo Abra http://localhost:8000 no navegador
start "" http://localhost:8000
%PY% server.py
pause