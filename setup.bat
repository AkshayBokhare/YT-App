@echo off
rem One-time setup: installs what the app needs. Run this once, then use start.bat.
cd /d "%~dp0"

where python >nul 2>nul || (echo Python is not installed. Install Python 3.12 from https://www.python.org/downloads/ and tick "Add Python to PATH". & pause & exit /b 1)
where npm >nul 2>nul || (echo Node.js is not installed. Install the LTS version from https://nodejs.org/ & pause & exit /b 1)

echo.
echo [1/2] Installing the voice engine (Python)... this takes a few minutes.
cd backend
if not exist .venv python -m venv .venv
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install -r requirements.txt || (echo Python setup failed. & pause & exit /b 1)
cd ..

echo.
echo [2/2] Installing the web app (Node)...
cd frontend
call npm install || (echo Node setup failed. & pause & exit /b 1)
cd ..

echo.
echo Setup finished. Now double-click start.bat to open the app.
pause
