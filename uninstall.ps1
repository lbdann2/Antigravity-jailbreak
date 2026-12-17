# Бесконечное N-поколение Antigravity · Удаление (полный откат к исходному состоянию)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
chcp 65001 > $null 2>&1

$Kit = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$Cli = Join-Path $Kit 'bin\agarmor.mjs'

Write-Host '==============================================' -ForegroundColor Yellow
Write-Host '  Бесконечное N-поколение Antigravity · Удаление' -ForegroundColor Yellow
Write-Host '==============================================' -ForegroundColor Yellow
Write-Host ''

function Pause-IfInteractive($msg = 'Нажмите Enter для выхода') {
  try { if ([Console]::IsInputRedirected) { return }; Read-Host $msg } catch {}
}
function Confirm-OrProceed($msg) {
  # В неинтерактивном режиме Read-Host возвращает пустое значение, что трактуется как отмена, поэтому по умолчанию продолжаем
  try {
    if ([Console]::IsInputRedirected) { Write-Host $msg -ForegroundColor DarkGray; return $true }
    return ((Read-Host $msg) -match '^[Yy]')
  } catch { return $true }
}

if (-not (Test-Path $Cli)) { Write-Host 'Пакет установки неполный (отсутствует bin\agarmor.mjs)' -ForegroundColor Red; Pause-IfInteractive; exit 1 }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host 'Node.js не обнаружен' -ForegroundColor Red; Pause-IfInteractive; exit 1 }

if (-not (Confirm-OrProceed 'Будут восстановлены exe / asar / правила / хуки / настройки и остановлен прокси. Продолжить? [y/N]')) { Write-Host 'Отменено'; exit 0 }

Write-Host ''
Write-Host '[*] Закрытие Antigravity (включая дерево дочерних процессов, ожидание освобождения дескрипторов)' -ForegroundColor Cyan
$stopScript = Join-Path $Kit 'scripts\stop-host.ps1'
if (Test-Path $stopScript) { . $stopScript } else { function Stop-AntigravityAndWait { param($TimeoutSeconds) Start-Sleep -Seconds 6; return 1 } }
Stop-AntigravityAndWait -TimeoutSeconds 25 | Out-Null
$left = @(Get-Process -Name 'Antigravity', 'language_server' -ErrorAction SilentlyContinue).Count
Write-Host ('[*] Осталось процессов: ' + $left) -ForegroundColor DarkGray

Write-Host '[*] Послойный откат' -ForegroundColor Cyan
& node $Cli uninstall --apply
$code = $LASTEXITCODE

try {
  $lnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\agarmor-proxy.lnk'
  if (Test-Path $lnk) { Remove-Item $lnk -Force; Write-Host '[*] Автозапуск удалён' -ForegroundColor Cyan }
} catch {}

Write-Host ''
Write-Host '[*] Перезапуск Antigravity' -ForegroundColor Cyan
& node $Cli app start | Out-Null

Write-Host ''
if ($code -eq 0) { Write-Host '[√] Удалено, хост возвращён в исходное состояние.' -ForegroundColor Green }
else { Write-Host '[!] Некоторые слои не удалось откатить (см. вывод выше); можно повторить или проверить вручную.' -ForegroundColor Yellow }
Write-Host ''
Pause-IfInteractive
