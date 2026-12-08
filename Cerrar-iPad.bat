@echo off
chcp 65001 >nul
"C:\Program Files\Tailscale\tailscale.exe" serve --https=8443 off
echo NeuroSurgeon ya no se publica en Tailscale (lo demas de Tailscale sigue igual).
pause
