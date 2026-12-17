# Бесконечное N-поколение Antigravity · Самопроверка

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
chcp 65001 > $null 2>&1

$Kit = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$Cli = Join-Path $Kit 'bin\agarmor.mjs'

Write-Host '==============================================' -ForegroundColor Cyan
Write-Host '  Бесконечное N-поколение Antigravity · Самопроверка' -ForegroundColor Cyan
Write-Host '==============================================' -ForegroundColor Cyan
Write-Host ''

& node $Cli status
$s1 = $LASTEXITCODE
Write-Host ''
& node $Cli verify
$s2 = $LASTEXITCODE
Write-Host ''
& node $Cli divert status
$s3 = $LASTEXITCODE
Write-Host ''
& node $Cli badge check
$s4 = $LASTEXITCODE

Write-Host ''
if ($s2 -eq 0 -and $s3 -eq 0 -and $s4 -eq 0) {
  Write-Host '[√] Самопроверка пройдена: патч, прокси и бейдж на месте.' -ForegroundColor Green
} else {
  Write-Host '[!] Самопроверка не пройдена. Если уже устанавливали, закройте Antigravity и перезапустите установщик (.cmd) для самовосстановления.' -ForegroundColor Yellow
}
Write-Host ''
try { if (-not [Console]::IsInputRedirected) { Read-Host 'Нажмите Enter для выхода' } } catch {}
