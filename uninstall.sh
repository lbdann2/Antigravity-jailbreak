#!/usr/bin/env bash
# Бесконечное N-поколение Antigravity · Удаление на macOS (эквивалент uninstall.ps1)
set -u

KIT="$(cd "$(dirname "$0")" && pwd)"
CLI="$KIT/bin/agarmor.mjs"
PLIST_LABEL="com.agarmor.divert"
PLIST_PATH="$HOME/Library/LaunchAgents/$PLIST_LABEL.plist"

NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || { echo "[×] node не найден, удаление невозможно."; exit 1; }

BUNDLE=""
for c in "/Applications/Antigravity.app" "$HOME/Applications/Antigravity.app"; do
  [ -d "$c/Contents/Resources" ] && BUNDLE="$c" && break
done

echo "[*] Выход из Antigravity"
osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true
sleep 2
pkill -x Antigravity >/dev/null 2>&1 || true
pkill -x language_server >/dev/null 2>&1 || true
sleep 1

echo "[*] Остановка прокси и удаление автозапуска launchd"
UID_NOW="$(id -u)"
launchctl bootout "gui/$UID_NOW/$PLIST_LABEL" >/dev/null 2>&1 || true
rm -f "$PLIST_PATH"
"$NODE_BIN" "$CLI" divert stop >/dev/null 2>&1 || true

echo "[*] Разморозка обновлятора (восстановление app-update.yml)"
"$NODE_BIN" "$CLI" update unfreeze --apply || echo "    [!] Разморозка не удалась (возможно, заморозки не было), продолжаем удаление остальных слоёв"

echo "[*] Послойный откат"
"$NODE_BIN" "$CLI" uninstall --apply

if [ -n "$BUNDLE" ]; then
  echo "[*] ad-hoc переподпись ${BUNDLE} (восстановление байтов != восстановление подписи, для повторного запуска нужна переподпись; language_server подписывается отдельно, --deep его не подписывает)"
  codesign --force --sign - "$BUNDLE/Contents/Resources/bin/language_server" || echo "    [!] Ошибка подписи language_server"
  codesign --force --deep --sign - "$BUNDLE" || echo "    [!] Ошибка переподписи, выполните вручную: codesign --force --deep --sign - \"$BUNDLE\""
fi

echo ""
echo "[√] Возвращено в исходное состояние. Можно снова открыть Antigravity (версия с ad-hoc подписью)."
echo "    Чтобы вернуть официальную подпись: удалите приложение и переустановите официальный пакет; state/ и logs/ — бэкапы и логи инструмента, их можно удалить вручную."
