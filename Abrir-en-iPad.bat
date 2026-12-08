@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   NeuroSurgeon en el iPad (por Tailscale)
echo ============================================
set "TS=C:\Program Files\Tailscale\tailscale.exe"
if not exist "%TS%" (
  echo No encuentro Tailscale en este ordenador.
  pause
  exit /b 1
)
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:5180/api/modelos | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo Arrancando NeuroSurgeon...
  start "NeuroSurgeon" cmd /c ""%~dp0Lanzar-NeuroSurgeon.bat" --sin-navegador"
  powershell -NoProfile -Command "for ($i=0; $i -lt 60; $i++) { try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:5180/api/modelos | Out-Null; exit 0 } catch { Start-Sleep 1 } }; exit 1"
  if errorlevel 1 (
    echo No arranca en el puerto 5180. Cierra otras ventanas de NeuroSurgeon y vuelve a probar.
    pause
    exit /b 1
  )
)
"%TS%" serve --bg --https=8443 http://127.0.0.1:5180 >nul
if errorlevel 1 (
  echo Tailscale no ha podido publicarlo. Prueba a ejecutar este archivo como administrador.
  pause
  exit /b 1
)
for /f "usebackq delims=" %%N in (`powershell -NoProfile -Command "(& '%TS%' status --json | ConvertFrom-Json).Self.DNSName.TrimEnd('.')"`) do set "NOMBRE=%%N"
echo.
echo Listo. En el iPad, con la app Tailscale abierta y la misma cuenta, abre:
echo.
echo     https://%NOMBRE%:8443
echo.
echo Solo lo ven tus dispositivos de Tailscale. Para dejar de publicarlo: Cerrar-iPad.bat
echo.
pause
