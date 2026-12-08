# Arranca NeuroSurgeon sin ventana (lo usa la tarea programada "NeuroSurgeon"; ver siempre.ps1).
# Si ya hay uno escuchando en el puerto 5180, no arranca otro: asi la tarea puede repetirse cada
# 5 minutos como vigilante y solo actua cuando el servidor se ha caido.
# La salida va a logs\servidor-<fecha>.log (se guardan los ultimos 14).
$ErrorActionPreference = 'Stop'
$base = $PSScriptRoot

if (Get-NetTCPConnection -LocalPort 5180 -State Listen -ErrorAction SilentlyContinue) { return }

$py = Join-Path $base '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) { throw "Falta el entorno .venv: abre una vez Lanzar-NeuroSurgeon.bat" }

$logs = Join-Path $base 'logs'
New-Item -ItemType Directory -Force $logs | Out-Null
Get-ChildItem $logs -Filter 'servidor-*.log' | Sort-Object Name -Descending | Select-Object -Skip 14 |
  Remove-Item -ErrorAction SilentlyContinue
$file = Join-Path $logs ("servidor-{0}.log" -f (Get-Date -Format 'yyyy-MM-dd'))
$env:PYTHONUTF8 = '1'
$env:PYTHONUNBUFFERED = '1'
Set-Location $base
Add-Content -Path $file -Encoding ascii -Value ("`r`n=== arranque {0} ===" -f (Get-Date -Format 's'))
# cmd hace la redireccion: PowerShell 5.1 convertiria cada linea de error en un registro de error.
cmd /c "`"$py`" server.py --sin-navegador >> `"$file`" 2>&1"
Add-Content -Path $file -Encoding ascii -Value ("=== parado {0} (codigo {1}) ===" -f (Get-Date -Format 's'), $LASTEXITCODE)
