@echo off
chcp 65001 >nul
title NEXUS - Cockpit Multi-IA
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Lancer-NEXUS.ps1"
if errorlevel 1 (
  echo.
  echo [NEXUS] Une erreur est survenue lors du lancement.
  pause
)
