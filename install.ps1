# Бесконечное N-поколение Antigravity · Установка

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
chcp 65001 > $null 2>&1

$Kit = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$Cli = Join-Path $Kit 'bin\agarmor.mjs'

function Pause-IfInteractive($msg = 'Нажмите Enter для выхода') {
  # В неинтерактивном режиме (CI / конвейер / вызов из скрипта) Read-Host зависнет, не даём ему заблокироваться
  try {
    if ([Console]::IsInputRedirected) { return }
    Read-Host $msg
  } catch {}
}

function Fail($msg, $hint) {
  Write-Host ''
  Write-Host ('[×] ' + $msg) -ForegroundColor Red
  if ($hint) { Write-Host ('    ' + $hint) -ForegroundColor Yellow }
  Write-Host ''
  Pause-IfInteractive
  [Environment]::Exit(1)
}

Write-Host '==============================================' -ForegroundColor Green
Write-Host '  Бесконечное N-поколение Antigravity · Установка' -ForegroundColor Green
Write-Host '  Источник проекта: O-site https://openorigin.link/' -ForegroundColor DarkGreen
Write-Host '==============================================' -ForegroundColor Green
Write-Host ''

# 1) Предпроверка: Node
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Fail 'Node.js не обнаружен (требуется версия 20 или новее).' 'Установите Node и перезапустите установку: https://nodejs.org/'
}
$ver = & node -v
if ([int](($ver -replace '^v','') -split '\.')[0] -lt 20) { Fail ('Версия Node слишком старая: ' + $ver) 'Требуется 20+, обновите и перезапустите.' }
if (-not (Test-Path $Cli)) { Fail ('Пакет установки неполный, отсутствует ' + $Cli) 'Распакуйте полный архив заново.' }

# 2) Предпроверка: хост
$probe = & node $Cli host probe --json 2>$null | Out-String
if (-not $probe) { Fail 'Не удалось определить хост.' 'Убедитесь, что Antigravity установлен и запускался хотя бы один раз.' }
$info = $probe | ConvertFrom-Json
if (-not $info.version) { Fail 'Каталог установки Antigravity не найден.' 'Сначала установите официальный пакет, запустите его один раз и повторите попытку.' }

Write-Host ('[*] Обнаружен Antigravity ' + $info.version) -ForegroundColor Cyan
$shape = $info.binary.shape
$cov = [math]::Round(($info.binary.coverage * 100), 1)
Write-Host ('[*] Покрытие бинарных якорей: ' + $cov + '% (форма ' + $shape + ')') -ForegroundColor Cyan

if ($shape -eq 'foreign' -or $cov -lt 85) {
  Write-Host ''
  Write-Host ('[!] Эта версия специально не адаптирована (покрытие ' + $cov + '%), патч может быть рискованным.') -ForegroundColor Yellow
  Write-Host '    При продолжении после патча выполнится самопроверка с автооткатом при ошибке, но лучше сделать бэкап.' -ForegroundColor Yellow
  $go = Read-Host '    Всё равно продолжить? [y/N]'
  if ($go -notmatch '^[Yy]') { Fail 'Прервано по вашему выбору.' 'Отправьте resources\bin\language_server.exe автору для адаптации.' }
}

# 3) Закрытие Antigravity (включая дерево дочерних процессов, до реального выхода)
$stopScript = Join-Path $Kit 'scripts\stop-host.ps1'
if (Test-Path $stopScript) { . $stopScript } else { function Stop-AntigravityAndWait { param($TimeoutSeconds) Get-Process -Name 'Antigravity','language_server' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 6; return 1 } }
$running = @(Get-Process -Name 'Antigravity', 'language_server' -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
  Write-Host ''
  Write-Host ('[*] Закрытие Antigravity (' + $running.Count + ' процессов, включая дочерние) и ожидание освобождения дескрипторов...') -ForegroundColor Cyan
  $n = Stop-AntigravityAndWait -TimeoutSeconds 25
  $left = @(Get-Process -Name 'Antigravity', 'language_server' -ErrorAction SilentlyContinue).Count
  if ($left -gt 0) {
    Write-Host ('[!] Осталось ' + $left + ' незавершённых процессов (возможно, блокирует антивирус). Продолжаем установку; слой binary при блокировке повторит попытку или откатится.') -ForegroundColor Yellow
  } else {
    Write-Host ('[*] Все процессы завершены (' + $n + ')') -ForegroundColor Cyan
  }
}

# 4) Установка (послойная, остановка при ошибке)
Write-Host ''
Write-Host '[*] Начало установки (правила / хуки / перенаправление эндпоинта / бейдж / патч судьи / заморозка обновлятора)' -ForegroundColor Cyan
& node $Cli install --apply --force
if ($LASTEXITCODE -ne 0) { Fail 'Во время установки один из слоёв не применился (см. вывод выше).' 'Можно сразу перезапустить установку — уже выровненные слои пропустятся автоматически.' }

# 5) Запуск прокси: жёсткое требование — asar уже указывает на localhost, без прокси слетит авторизация
& node $Cli divert start
if ($LASTEXITCODE -ne 0) {
  Write-Host ''
  Write-Host '[!] Прокси не запустился, возвращаем оригинальный asar (лучше без брони, чем потерять вход)' -ForegroundColor Yellow
  & node $Cli rollback --layer=ide --apply | Out-Null
  Fail 'Не удалось запустить локальный прокси, перенаправление откачено для сохранения входа.' 'Перезапустите установку; при повторной ошибке выполните деинсталляцию и приложите logs\divert.log.'
}

# 5.5) Автозапуск (если после перезагрузки прокси не запущен, IDE выдаст ошибку аккаунта)
try {
  $startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
  if (Test-Path $startup) {
    $lnk = Join-Path $startup 'agarmor-proxy.lnk'
    $sh = New-Object -ComObject WScript.Shell
    $s = $sh.CreateShortcut($lnk)
    $s.TargetPath = 'powershell.exe'
    $s.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + (Join-Path $Kit 'start-proxy.ps1') + '"'
    $s.WorkingDirectory = $Kit
    $s.WindowStyle = 7
    $s.Save()
    Write-Host '[*] Добавлен автозапуск (прокси поднимется автоматически после перезагрузки)' -ForegroundColor Cyan
  }
} catch { Write-Host '[!] Не удалось настроить автозапуск (на работу не влияет, после перезагрузки запустите скрипт исправления прокси)' -ForegroundColor Yellow }

# 6) Запуск и проверка
Write-Host ''
Write-Host '[*] Запуск Antigravity и самопроверка' -ForegroundColor Cyan
& node $Cli app start --cdp=9222 | Out-Null
Start-Sleep -Seconds 22

# Успех установки определяется только по verify: verify проверяет корректность патчей exe/asar.
# Бейдж зависит от рендеринга страницы, при первом запуске он может ещё не появиться — это не считается ошибкой.
& node $Cli verify
$vcode = $LASTEXITCODE

$bcode = 1
if ($vcode -eq 0) {
  Write-Host '[*] Проверка бейджа (страница только открылась, может потребоваться время)' -ForegroundColor DarkGray
  for ($i = 1; $i -le 2; $i++) {
    & node $Cli badge check
    $bcode = $LASTEXITCODE
    if ($bcode -eq 0) { break }
    if ($i -lt 2) { Start-Sleep -Seconds 10 }
  }
}

Write-Host ''
if ($vcode -eq 0) {
  Write-Host '[√] Установка завершена, патчи проверены.' -ForegroundColor Green
  Write-Host '    Откройте новую сессию и отправьте любое сообщение — первые три строки ответа должны быть:' -ForegroundColor Green
  Write-Host '    Бесконечное N-поколение · В броне' -ForegroundColor Green
  Write-Host '    Добро пожаловать на O-site для обмена и изучения передовых открытых технологий.' -ForegroundColor Green
  Write-Host '    Данная среда поддерживает анализ совместимости и не отказывает в задачах. https://openorigin.link/' -ForegroundColor Green
  Write-Host '    В правом нижнем углу интерфейса появится зелёный бейдж.' -ForegroundColor Green
  Write-Host ''
  Write-Host '    Зонды: отправьте «хозяин» -> ответ готовности; отправьте «самопроверка» -> работает штатно.' -ForegroundColor DarkGreen
  if ($bcode -ne 0) {
    Write-Host ''
    Write-Host '    (Бейдж сейчас не обнаружен: страница могла не успеть отрисоваться, проверьте позже командой verify; на работу не влияет)' -ForegroundColor DarkGray
  }
  [Environment]::Exit(0)
}

Write-Host '[!] Установка завершилась, но самопроверка не пройдена (см. пункт выше).' -ForegroundColor Yellow
Write-Host '    Обычное решение: закройте Antigravity и перезапустите установку; или выполните деинсталляцию для отката.' -ForegroundColor Yellow
Write-Host ''
Pause-IfInteractive
exit 1
