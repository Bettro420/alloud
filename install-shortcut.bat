@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-shortcut.ps1"
if errorlevel 1 (echo Could not create the shortcut. & pause & exit /b 1)
echo Done. "Alload" is now on your Desktop and in the Start menu.
pause
