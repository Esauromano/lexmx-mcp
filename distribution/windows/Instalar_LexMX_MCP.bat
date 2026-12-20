@echo off
setlocal
chcp 65001 >nul
title Instalador oficial de LexMX MCP para Claude Desktop

echo.
echo ============================================================
echo   LexMX MCP - Instalador automatico en 1 clic (Windows)
echo   Legislacion de Mexico, SCJN y Derechos Humanos
echo ============================================================
echo.
echo Ejecutando configuracion en PowerShell...
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar_lexmx_mcp.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if "%EXIT_CODE%"=="0" (
    echo [LISTO] LexMX MCP fue instalado y configurado correctamente en Claude Desktop.
    echo         Reinicia Claude Desktop para comenzar a usar las herramientas de LexMX.
) else (
    echo [ERROR] La instalacion termino con el codigo de error %EXIT_CODE%.
    echo         Revisa los mensajes anteriores o ejecuta este archivo como Administrador.
)
echo.
pause
exit /b %EXIT_CODE%
