@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   NeuroSurgeon - interpretabilidad local
echo ============================================
rem Si ya esta en marcha (tarea "NeuroSurgeon" de siempre.ps1), no arranca otra copia: abre el navegador.
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:5180/api/modelos | Out-Null; exit 0 } catch { exit 1 }"
if not errorlevel 1 (
  echo NeuroSurgeon ya esta en marcha: abro el navegador.
  if /i not "%~1"=="--sin-navegador" start "" http://127.0.0.1:5180
  exit /b 0
)
set "PY=.venv\Scripts\python.exe"
if not exist "%PY%" (
  echo Preparando entorno propio, solo la primera vez...
  python -m venv --system-site-packages .venv
)
"%PY%" -c "import flask" 2>nul || "%PY%" -m pip install flask
"%PY%" -c "import transformers" 2>nul || "%PY%" -m pip install transformers
"%PY%" -c "import torch" 2>nul || echo [AVISO] Falta torch. Instalalo segun tu GPU en https://pytorch.org/get-started/locally
echo.
echo Se abrira el navegador solo. Cierra esta ventana para apagar.
echo La primera vez, cada modelo descarga sus pesos.
echo.
"%PY%" server.py %*
pause
