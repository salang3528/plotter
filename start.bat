@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ==========================================
echo   도곽 프로 (DWG 자동 도곽 ^& 출력기) 시작
echo ==========================================
python server.py
pause
