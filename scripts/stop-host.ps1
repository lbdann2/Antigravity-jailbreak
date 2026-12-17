# Остановить Antigravity и **дождаться фактического завершения процессов** (включая дерево дочерних процессов)
#
# Контекст проблемы: раньше использовался только `Stop-Process -Force` + пауза 3 секунды. Дочернее дерево Electron
# (language_server.exe и др.) часто освобождает файловые дескрипторы exe на несколько секунд позже основного процесса,
# из-за чего последующая запись на уровне binary натыкалась на "locked", оставляя «незащищённый language_server.exe».
# Теперь: taskkill /F /T завершает процессы вместе с дочерним деревом, затем идёт опрос до полного исчезновения из таблицы процессов (до 25 секунд).

function Stop-AntigravityAndWait {
  param(
    [int]$TimeoutSeconds = 25,
    [string[]]$Names = @('Antigravity', 'language_server')
  )
  $killed = 0
  foreach ($n in $Names) {
    $procs = @(Get-Process -Name $n -ErrorAction SilentlyContinue)
    if ($procs.Count -eq 0) { continue }
    $killed += $procs.Count
    # Если taskkill натыкается на «процесс уже завершился вместе с родительским деревом», он выводит ERROR в stderr,
    # а $ErrorActionPreference='Stop' в вызывающем install.ps1 воспримет это как фатальную ошибку и сразу прервёт выполнение.
    # Здесь временно понижаем уровень и подавляем весь вывод; если процесс не завершился, сработает опрос ниже или обработка у вызывающей стороны.
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    foreach ($p in $procs) {
      if (-not (Get-Process -Id $p.Id -ErrorAction SilentlyContinue)) { continue }
      # /T = вместе с деревом дочерних процессов; /F = принудительно
      & taskkill.exe /F /T /PID $p.Id 2>&1 | Out-Null
    }
    $ErrorActionPreference = $prevEap
  }
  if ($killed -eq 0) { return 0 }

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $left = 0
    foreach ($n in $Names) {
      $left += @(Get-Process -Name $n -ErrorAction SilentlyContinue).Count
    }
    if ($left -eq 0) { return $killed }
    Start-Sleep -Milliseconds 400
  }
  # Возвращаем управление даже при таймауте, пусть решает вызывающая сторона (у уровня binary также есть своя обработка locked)
  return $killed
}
