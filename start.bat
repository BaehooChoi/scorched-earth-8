@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules\ws call npm install
rem 공유기 포트포워딩으로 공인 IP를 열었다면 아래 줄 맨 앞의 rem 을 지우고 주소를 맞추세요
rem set PUBLIC_URL=http://124.51.219.20:3000
node server.js
pause
