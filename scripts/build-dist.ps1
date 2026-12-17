# Бесконечное N-поколение Antigravity · Сборка релизного пакета (с самопроверкой; при ошибке сборка прерывается)
#
# Исторический инцидент: параметр /XD state logs у robocopy сопоставлял «каталоги с таким именем на любом уровне»,
# из-за чего был целиком исключён каталог исходников src\state\ — и на середине установки пользователи получали
# ERR_MODULE_NOT_FOUND: src\state\lock.mjs. Поэтому здесь:
#   1) исключаем runtime-каталоги строго по «абсолютным путям верхнего уровня»;
#   2) после сборки делаем пофайловую сверку (должно быть упаковано N файлов vs фактически N), при несовпадении сразу падаем;
#   3) запускаем дымовой тест резолва модулей из распакованной копии (bin/agarmor.mjs host probe).
#
# Использование: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-dist.ps1 [-Version 3.0.0]

param(
  [string]$Version = ''
)

$ErrorActionPreference = 'Stop'
$KitRoot = Split-Path -Parent $PSScriptRoot     # Корень репозитория
$OutDir  = Split-Path -Parent $KitRoot          # Артефакт сохраняется на уровень выше репозитория, чтобы не считаться «файлом внутри репозитория»
if (-not $Version) {
  $pkg = Get-Content (Join-Path $KitRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $Version = $pkg.version
}
# Имена вложений GitHub Release не поддерживают не-ASCII символы (на практике не-ASCII имена отбрасываются → default.zip),
# поэтому локальный пакет имеет русское имя, а при загрузке на GitHub переименовывается в Antigravity-Armor-Break-v<версия>.zip.
$Name   = 'Бесконечное-N-поколение-Antigravity'
$Stage  = Join-Path $env:TEMP ('agarmor-dist-' + [guid]::NewGuid().ToString('N').Substring(0,8))
$ZipName = "$Name-v$Version.zip"
$ZipPath = Join-Path $OutDir $ZipName

# Runtime-каталоги верхнего уровня: исключаем только эти абсолютные пути, никогда не фильтруем по имени (src\state должен сохраниться)
$ExcludeDirs = @(
  (Join-Path $KitRoot '.git'),
  (Join-Path $KitRoot 'state'),
  (Join-Path $KitRoot 'logs'),
  (Join-Path $KitRoot 'dist'),
  (Join-Path $KitRoot 'node_modules')
) | Where-Object { Test-Path $_ }

function Say($m, $c = 'Gray') { Write-Host $m -ForegroundColor $c }

Say "Сборка $Name v$Version" 'Green'
Say "Репозиторий: $KitRoot"
Say "Временный каталог: $Stage"

# ── 1) Копирование ──────────────────────────────────────
New-Item -ItemType Directory -Path (Join-Path $Stage $Name) -Force | Out-Null
$robo = @($KitRoot, (Join-Path $Stage $Name), '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/XF', '*.log', '*.bak')
if ($ExcludeDirs.Count) { $robo += @('/XD') + $ExcludeDirs }
& robocopy @robo | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Ошибка robocopy (exit $LASTEXITCODE)" }
# Заглушки для runtime-каталогов (установщик будет писать в них)
New-Item -ItemType Directory -Force (Join-Path $Stage "$Name\state"), (Join-Path $Stage "$Name\logs") | Out-Null

# ── 2) Пофайловая сверка: должно быть vs фактически ─────
# Внимание: $env:TEMP может быть в коротком формате (ADMINI~1), тогда как Get-ChildItem возвращает длинный путь,
# и прямое использование Substring даст смещение. Сначала приводим обе базы к реальному полному пути.
$KitFull = (Get-Item $KitRoot).FullName
$PkgFull = (Get-Item (Join-Path $Stage $Name)).FullName
$relList = Get-ChildItem $KitFull -Recurse -File -Force |
  ForEach-Object { $_.FullName.Substring($KitFull.Length).TrimStart('\') } |
  Where-Object { $_ -notmatch '^(state|logs|dist|node_modules|\.git)\\' -and $_ -notmatch '\.(log|bak)$' }
$pkgList = Get-ChildItem $PkgFull -Recurse -File -Force |
  ForEach-Object { $_.FullName.Substring($PkgFull.Length).TrimStart('\') }
$missing = @($relList | Where-Object { $pkgList -notcontains $_ })

Say ("Сверка: ожидалось {0} / фактически {1}" -f $relList.Count, $pkgList.Count)
if ($missing.Count -gt 0) {
  Say ("[×] Не хватает {0} файлов в сборке, самая частая причина — ложное срабатывание /XD по имени:" -f $missing.Count) 'Red'
  $missing | Select-Object -First 15 | ForEach-Object { Say ("    " + $_) 'Red' }
  throw 'Сборка неполная, выпуск пакета отклонён'
}

# Каталоги исходников обязательны (прямая проверка после того инцидента)
$mustHave = @('src\state', 'src\cli', 'src\layers', 'src\host', 'src\probe', 'src\util',
              'assets\hooks', 'assets\frames', 'profiles\hosts', 'bin', 'tests',
              'install.ps1', 'install.sh', 'uninstall.sh', 'start-proxy.sh', 'MACOS.md',
              'Установка.cmd', 'Удаление.cmd', 'Проверка.cmd', 'agarmor.config.json')
foreach ($p in $mustHave) {
  if (-not (Test-Path (Join-Path $Stage "$Name\$p"))) { throw "Отсутствует ключевой путь: $p" }
}
Say 'Ключевые пути: все на месте' 'Green'

# ── 2.5) Файлы .ps1 обязаны иметь UTF-8 BOM ──────────────
# Windows PowerShell 5.1 читает UTF-8 без BOM как ANSI/GBK, из-за чего не-ASCII символы искажаются и сразу возникает синтаксическая ошибка.
# Точка входа установки — Установка.cmd → powershell -File install.ps1, поэтому при потере BOM в install.ps1
# двойной клик пользователя выдаёт сплошной ParserError (поймано на практике в v3.1.1). Принудительно восстанавливаем BOM при сборке и проверяем.
$ps1 = @(Get-ChildItem (Join-Path $Stage $Name) -Recurse -File -Filter *.ps1)
$fixedBom = 0
$utf8Bom = New-Object System.Text.UTF8Encoding($true)
foreach ($f in $ps1) {
  $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
  $hasBom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
  if (-not $hasBom) {
    $text = $null
    try {
      $strict = [System.Text.Encoding]::GetEncoding('utf-8', [System.Text.EncoderFallback]::ExceptionFallback, [System.Text.DecoderFallback]::ExceptionFallback)
      $text = $strict.GetString($bytes)
    } catch { $text = [System.Text.Encoding]::GetEncoding(936).GetString($bytes) }
    [System.IO.File]::WriteAllText($f.FullName, $text, $utf8Bom)
    $fixedBom++
  }
}
Say ("Проверка BOM у `.ps1: {0} файлов, добавлен BOM для {1}" -f $ps1.Count, $fixedBom) 'Green'
foreach ($f in $ps1) {
  $b = [System.IO.File]::ReadAllBytes($f.FullName)
  if (-not ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF)) {
    throw ("У `.ps1 по-прежнему отсутствует BOM (двойной клик для установки вызовет синтаксическую ошибку): " + $f.Name)
  }
}

# ── 3) Дымовой тест: резолв модулей из временной копии (запущенный хост не требуется) ──
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
  # probe bank читает только локальную базу вопросов: при этом импортируются все подмодули, и при потере файла в src\state возникнет ERR_MODULE_NOT_FOUND
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $smoke = (& node (Join-Path $Stage "$Name\bin\agarmor.mjs") probe bank 2>&1 | Out-String)
  $smokeCode = $LASTEXITCODE
  $ErrorActionPreference = $prev
  if ($smoke -match 'ERR_MODULE_NOT_FOUND|Cannot find module|Cannot find package') {
    Say '[×] Дымовой тест не пройден: не удалось разрешить модуль (скорее всего, при сборке потерян каталог)' 'Red'
    Say $smoke.Trim() 'Red'
    throw 'Выпуск пакета отклонён'
  }
  if ($smokeCode -ne 0) {
    Say ('[×] Дымовой тест не пройден: код возврата probe bank ' + $smokeCode) 'Red'
    Say $smoke.Trim() 'Red'
    throw 'Выпуск пакета отклонён'
  }
  Say 'Дымовой тест: все модули разрешаются корректно (probe bank пройден)' 'Green'
} else {
  Say '[!] node не установлен, дымовой тест пропущен (на сборку пакета не влияет)' 'Yellow'
}

# ── 4) Сборка zip (сохраняем Unix-биты +x для .sh, чтобы на macOS работало сразу после распаковки) ──
if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
$py = Get-Command python -ErrorAction SilentlyContinue
if ($py) {
  $pyCode = @'
import os, sys, zipfile
stage, name, zip_path = sys.argv[1], sys.argv[2], sys.argv[3]
root = os.path.join(stage, name)
with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = os.path.relpath(dirpath, stage).replace('\\', '/')
        if not filenames and not dirnames:
            zi = zipfile.ZipInfo(rel_dir + '/')
            zi.create_system = 3
            zi.external_attr = (0o40755 << 16) | 0x10
            zf.writestr(zi, '')
        for fn in filenames:
            full = os.path.join(dirpath, fn)
            arc = os.path.relpath(full, stage).replace('\\', '/')
            zi = zipfile.ZipInfo.from_file(full, arc)
            zi.create_system = 3
            mode = 0o100755 if fn.endswith('.sh') else 0o100644
            zi.external_attr = (mode << 16)
            with open(full, 'rb') as f:
                zf.writestr(zi, f.read(), compress_type=zipfile.ZIP_DEFLATED)
'@
  $pyCode | & python - $Stage $Name $ZipPath
  if ($LASTEXITCODE -ne 0) { throw "Ошибка упаковки python zipfile (exit $LASTEXITCODE)" }
} else {
  Compress-Archive -Path (Join-Path $Stage $Name) -DestinationPath $ZipPath -CompressionLevel Optimal
}
$mb = [math]::Round((Get-Item $ZipPath).Length / 1MB, 2)
Say ("[√] Собрано: {0} ({1} МБ, файлов: {2})" -f $ZipPath, $mb, $pkgList.Count) 'Green'
Remove-Item $Stage -Recurse -Force -ErrorAction SilentlyContinue
