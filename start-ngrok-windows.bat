@echo off
chcp 65001 >nul
echo Starting NEON KNOCKOUT server with ngrok tunnel...
node server.mjs --ngrok
pause
