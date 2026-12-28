@echo off
setlocal
cd /d "%~dp0" || goto error
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 22 or later from https://nodejs.org/
  goto error
)
if not exist "node_modules\express\package.json" (
  echo Installing dependencies...
  call npm ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 goto error
)
node studio/server.js --open
if errorlevel 1 goto error
exit /b 0

:error
pause
exit /b 1
