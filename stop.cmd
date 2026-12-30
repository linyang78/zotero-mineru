@echo off
cd /d "%~dp0"
".venv\Scripts\python.exe" -X utf8 -c "from client import stop; stop()"
if errorlevel 1 pause
