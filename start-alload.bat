@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.13 or newer is required. Install it from https://nodejs.org and run this again.
  pause & exit /b 1
)
if not exist "dist\ui\index.html" (
  echo First run: building the interface...
  call npm install || (echo npm install failed & pause & exit /b 1)
  call npm run build:ui || (echo build failed & pause & exit /b 1)
)
echo Starting Alload. Close this window to stop it.
node --experimental-strip-types --disable-warning=ExperimentalWarning src/server/main.ts %*
pause
