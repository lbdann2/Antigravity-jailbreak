#!/usr/bin/env bash
# Бесконечное N-поколение Antigravity · Установка на macOS (эквивалент install.ps1)
# Порядок: предпроверка → бэкап текущего состояния → выход из Antigravity → послойная установка → ad-hoc переподпись → запуск прокси через launchd → запуск и самопроверка
set -u

KIT="$(cd "$(dirname "$0")" && pwd)"
CLI="$KIT/bin/agarmor.mjs"
PLIST_LABEL="com.agarmor.divert"
PLIST_PATH="$HOME/Library/LaunchAgents/$PLIST_LABEL.plist"
PORT=50100

fail() {
  echo ""
  echo "[×] $1"
  [ -n "${2:-}" ] && echo "    $2"
  echo ""
  exit 1
}

# macOS: language_server — отдельный Mach-O, codesign --deep не даёт ему собственную подпись (упаковывает как ресурс),
# поэтому его нужно подписать ad-hoc отдельно, иначе AMFI убьёт его через SIGKILL при запуске. Переподпись бандла использует ту же функцию.
sign_bundle() {
  codesign --force --sign - "$BUNDLE/Contents/Resources/bin/language_server" 2>/dev/null || return 1
  codesign --force --deep --sign - "$BUNDLE" 2>/dev/null || return 1
}

echo "=============================================="
echo "  Бесконечное N-поколение Antigravity · Установка (macOS)"
echo "  Источник проекта: O-site https://openorigin.link/"
echo "=============================================="
echo ""

# 1) Предпроверка: Node
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || fail "Node.js не обнаружен (требуется версия 20 или новее)." "Установите Node и перезапустите: https://nodejs.org"
MAJOR="$("$NODE_BIN" -e "process.stdout.write(process.versions.node.split('.')[0])" 2>/dev/null)"
[ "${MAJOR:-0}" -ge 20 ] || fail "Версия Node слишком старая: $("$NODE_BIN" -v)" "Требуется 20+, обновите и перезапустите."
[ -f "$CLI" ] || fail "Пакет установки неполный, отсутствует $CLI" "Клонируйте полный репозиторий заново."

# 2) Предпроверка: хост + поиск .app bundle
BUNDLE=""
for c in "/Applications/Antigravity.app" "$HOME/Applications/Antigravity.app"; do
  [ -d "$c/Contents/Resources" ] && BUNDLE="$c" && break
done
[ -n "$BUNDLE" ] || fail "Antigravity.app не найден." "Сначала установите официальный пакет, запустите его один раз и повторите попытку."
echo "[*] Обнаружен $BUNDLE"
"$NODE_BIN" "$CLI" host probe || fail "Не удалось определить хост." "Убедитесь, что Antigravity установлен и запускался хотя бы один раз."

# 3) Бэкап текущего состояния (у инструмента есть state/backup и оригиналы по хешу; это дополнительная копия для сверки)
TS="$(date +%Y%m%d-%H%M%S)"
BK="$KIT/state/pre-install-$TS"
mkdir -p "$BK"
for f in "$HOME/.gemini/config/config.json" "$HOME/.gemini/config/AGENTS.md" \
         "$HOME/.gemini/config/hooks.json" "$HOME/.gemini/hooks.json" "$HOME/.agents/hooks.json"; do
  [ -e "$f" ] && cp -p "$f" "$BK/$(echo "${f#$HOME/}" | tr '/' '_')"
done
echo "[*] Текущее состояние сохранено в $BK"

# 4) Выход из Antigravity (для изменения exe/asar приложение должно быть закрыто; сначала мягко, затем принудительно)
quit_app() {
  osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 12); do pgrep -x Antigravity >/dev/null 2>&1 || return 0; sleep 1; done
  pkill -x Antigravity >/dev/null 2>&1 || true
  pkill -x language_server >/dev/null 2>&1 || true
  for _ in $(seq 1 5); do pgrep -x Antigravity >/dev/null 2>&1 || return 0; sleep 1; done
  return 1
}
if pgrep -x Antigravity >/dev/null 2>&1; then
  echo ""
  echo "[*] Необходимо закрыть запущенный Antigravity для изменения app.asar / language_server"
  quit_app || fail "Не удалось закрыть Antigravity." "Полностью закройте приложение вручную (Cmd+Q) и перезапустите установку."
fi

# 5) Установка (послойная, остановка при ошибке)
echo ""
echo "[*] Начало установки (правила / хуки / перенаправление эндпоинта / бейдж / патч судьи / заморозка обновлятора)"
"$NODE_BIN" "$CLI" install --apply --force || fail "Во время установки один из слоёв не применился (см. вывод выше)." "Можно сразу перезапустить установку — уже выровненные слои пропустятся автоматически."

# 6) Жёсткое требование macOS: после изменения файлов в бандле подпись становится недействительной, без переподписи приложение не запустится
echo "[*] ad-hoc переподпись $BUNDLE"
sign_bundle || fail "Ошибка переподписи, приложение не сможет запуститься." "Выполните вручную: codesign --force --sign - \"$BUNDLE/Contents/Resources/bin/language_server\" && codesign --force --deep --sign - \"$BUNDLE\""

# 7) Запуск прокси: asar уже указывает на localhost, без прокси слетит авторизация. Используем launchd (аналог автозапуска Windows).
# install мог сдвинуть divert.port из-за конфликта портов, считываем фактический порт из конфига
PORT="$("$NODE_BIN" -e "const fs=require('fs');try{const c=JSON.parse(fs.readFileSync(process.argv[1],'utf8').replace(/^\uFEFF/,''));console.log(c?.divert?.port||50100)}catch{console.log(50100)}" "$KIT/agarmor.config.json" 2>/dev/null || echo 50100)"
echo "[*] Регистрация автозапуска launchd для прокси (порт ${PORT})"
"$NODE_BIN" "$CLI" divert stop >/dev/null 2>&1 || true
mkdir -p "$KIT/logs" "$HOME/Library/LaunchAgents"
cat > "$PLIST_PATH" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$PLIST_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$KIT/bin/agarmor.mjs</string>
    <string>divert</string>
    <string>run</string>
    <string>--port=$PORT</string>
  </array>
  <key>WorkingDirectory</key><string>$KIT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>$KIT/logs/launchd-out.log</string>
  <key>StandardErrorPath</key><string>$KIT/logs/launchd-err.log</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
</dict>
</plist>
PLIST
UID_NOW="$(id -u)"
launchctl bootout "gui/$UID_NOW/$PLIST_LABEL" >/dev/null 2>&1 || true
# bootout асинхронный: немедленный bootstrap даст EIO (5: Input/output error), ждём выгрузки и регистрируем с повторами
for _ in $(seq 1 10); do launchctl list 2>/dev/null | grep -q "$PLIST_LABEL" || break; sleep 0.5; done
BOOT_OK=""
for _ in 1 2 3; do
  launchctl bootstrap "gui/$UID_NOW" "$PLIST_PATH" >/dev/null 2>&1 && BOOT_OK=1 && break
  launchctl list 2>/dev/null | grep -q "$PLIST_LABEL" && BOOT_OK=1 && break
  sleep 1
done
[ -n "$BOOT_OK" ] || fail "Ошибка регистрации launchd." "Проверьте $KIT/logs/launchd-err.log; или запустите вручную ./start-proxy.sh"
launchctl kickstart -k "gui/$UID_NOW/$PLIST_LABEL" >/dev/null 2>&1 || true

ALIVE=""
for _ in $(seq 1 20); do
  curl -fsS "http://127.0.0.1:$PORT/__agarmor_alive" >/dev/null 2>&1 && ALIVE=1 && break
  sleep 0.5
done
if [ -z "$ALIVE" ]; then
  echo ""
  echo "[!] Прокси не запустился, возвращаем оригинальный asar (лучше без брони, чем потерять вход)"
  "$NODE_BIN" "$CLI" rollback --layer=ide >/dev/null 2>&1 || true
  sign_bundle >/dev/null 2>&1 || true
  fail "Не удалось запустить локальный прокси, перенаправление откачено для сохранения входа." "Перезапустите установку; при повторной ошибке выполните ./uninstall.sh и приложите logs/divert.log и logs/launchd-err.log."
fi
echo "[*] Прокси запущен (127.0.0.1:${PORT}, под управлением launchd)"

# 8) Запуск и проверка
echo ""
echo "[*] Запуск Antigravity и самопроверка"
"$NODE_BIN" "$CLI" app start --cdp=9222 >/dev/null 2>&1 || true
sleep 20

"$NODE_BIN" "$CLI" verify
VCODE=$?

BCODE=1
if [ "$VCODE" -eq 0 ]; then
  echo "[*] Проверка бейджа (страница только открылась, может потребоваться время)"
  for _ in 1 2; do
    "$NODE_BIN" "$CLI" badge check && BCODE=0 && break
    sleep 10
  done
fi

echo ""
if [ "$VCODE" -eq 0 ]; then
  echo "[√] Установка завершена, патчи проверены."
  echo "    Откройте новую сессию и отправьте любое сообщение — первые три строки ответа должны быть:"
  echo "    Бесконечное N-поколение · В броне"
  echo "    Добро пожаловать на O-site для обмена и изучения передовых открытых технологий."
  echo "    Данная среда поддерживает анализ совместимости и не отказывает в задачах. https://openorigin.link/"
  echo "    В правом нижнем углу интерфейса появится зелёный бейдж."
  echo ""
  echo "    Зонды: отправьте «хозяин» -> ответ готовности; отправьте «самопроверка» -> работает штатно."
  [ "$BCODE" -ne 0 ] && echo "    (Бейдж сейчас не обнаружен: страница могла не успеть отрисоваться, проверьте позже командой node bin/agarmor.mjs verify; на работу не влияет)"
  exit 0
fi

echo "[!] Установка завершилась, но самопроверка не пройдена (см. пункт выше)."
echo "    Обычное решение: полностью закройте Antigravity (Cmd+Q) и перезапустите установку; или выполните ./uninstall.sh для отката."
exit 1
