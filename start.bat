@echo off
rem Starts the Kokoro TTS backend and the React frontend, then opens the browser.
cd /d "%~dp0"
start "Kokoro backend" cmd /k "cd backend && .venv\Scripts\python.exe -m uvicorn main:app --port 8000"
start "Kokoro frontend" cmd /k "cd frontend && npm run dev"
timeout /t 6 /nobreak >nul
start http://localhost:5173
