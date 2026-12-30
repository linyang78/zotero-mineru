@echo off
cd /d "%~dp0"
".venv\Scripts\python.exe" -B -X utf8 status.py
pause
