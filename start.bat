@echo off
echo ==========================================
echo      VOZLENS - Quick Start
echo ==========================================
echo.
echo Checking Node.js...
node --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found!
    echo Please install from: https://nodejs.org
    pause
    exit /b 1
)
echo [OK] Node.js found
echo.
echo Installing dependencies...
call npm install
if errorlevel 1 (
    echo [ERROR] npm install failed!
    pause
    exit /b 1
)
echo [OK] Dependencies installed
echo.
if not exist .env (
    if exist .env.example copy .env.example .env >nul
    echo [NOTE] Created .env. Open it and paste your GEMINI_API_KEY, then run this again.
    echo Free key: https://aistudio.google.com/apikey
    pause
    exit /b 0
)
echo Starting Vozlens Server...
echo.
node server.js
pause

