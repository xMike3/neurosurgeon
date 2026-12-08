# NeuroSurgeon siempre encendido (para el iPad en casa y fuera, por Tailscale).
#   .\siempre.ps1            crea la tarea programada "NeuroSurgeon" y la arranca ya
#   .\siempre.ps1 -Quitar    la quita (el servidor sigue hasta que lo pares o cierres sesion)
#   .\siempre.ps1 -Reiniciar para el servidor y lo vuelve a arrancar (tras cambiar el codigo)
#
# La tarea ejecuta arrancar-oculto.ps1 sin ventana al iniciar sesion (con 1 min de margen para que
# Tailscale este listo) y cada 5 minutos: si el servidor se ha caido, vuelve solo. No necesita
# administrador, solo funciona con tu sesion iniciada (pantalla bloqueada vale) y nunca despierta
# el PC. La publicacion en Tailscale (https :8443) es aparte: Abrir-en-iPad.bat / Cerrar-iPad.bat.
param([switch]$Quitar, [switch]$Reiniciar)
$ErrorActionPreference = 'Stop'
$base = $PSScriptRoot
$name = 'NeuroSurgeon'

function Stop-Servidor {
  $ids = Get-NetTCPConnection -LocalPort 5180 -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique
  $all = Get-CimInstance Win32_Process
  foreach ($procId in $ids) {
    $cur = $all | Where-Object { $_.ProcessId -eq $procId }
    while ($cur) {
      $parent = $all | Where-Object { $_.ProcessId -eq $cur.ParentProcessId }
      $esNuestro = $cur.Name -in @('python.exe', 'cmd.exe') -or
        ($cur.Name -eq 'powershell.exe' -and $cur.CommandLine -match 'arrancar-oculto\.ps1')
      if (-not $esNuestro) { break }
      Stop-Process -Id $cur.ProcessId -Force -ErrorAction SilentlyContinue
      $cur = $parent
    }
  }
  for ($i = 0; $i -lt 20 -and (Get-NetTCPConnection -LocalPort 5180 -State Listen -ErrorAction SilentlyContinue); $i++) {
    Start-Sleep -Milliseconds 500
  }
}

if ($Quitar) {
  if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    Write-Host 'Quitada la tarea programada "NeuroSurgeon".'
  } else { Write-Host 'No habia tarea programada.' }
  return
}

if ($Reiniciar) {
  Stop-Servidor
  Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  Start-ScheduledTask -TaskName $name
  Write-Host 'NeuroSurgeon reiniciado.'
  return
}

$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$run = Join-Path $base 'arrancar-oculto.ps1'
$action = New-ScheduledTaskAction -Execute $ps -WorkingDirectory $base `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$run`""
$user = "$env:USERDOMAIN\$env:USERNAME"
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User $user
$atLogon.Delay = 'PT1M'
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Seconds 0)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger @($atLogon, $watchdog) -Settings $settings `
  -Principal $principal -Description 'NeuroSurgeon: servidor en el puerto 5180 para el iPad, con vigilancia cada 5 min' `
  -Force | Out-Null
Start-ScheduledTask -TaskName $name
Write-Host 'Listo: NeuroSurgeon arranca solo al iniciar sesion y vuelve en <= 5 min si se cae.'
Write-Host "Registro: $(Join-Path $base 'logs')"
