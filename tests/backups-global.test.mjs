// Регрессионный тест патча v3.1.1: хранилище оригиналов доступно между каталогами (восстановление работает даже при удалении из другого каталога kit)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveOriginal, originalKeyFor, getOriginal, listOriginals, globalBackupDir, restoreOriginal } from '../src/state/backups.mjs'

// Используем изолированный каталог, чтобы тесты не записывали мусорные оригиналы в реальное глобальное хранилище (%LOCALAPPDATA%\\agarmor\\host-backups)
const TEST_STORE = mkdtempSync(join(tmpdir(), 'agarmor-store-'))
process.env.AGARMOR_BACKUP_DIR = TEST_STORE

const mkCfg = () => {
  const root = mkdtempSync(join(tmpdir(), 'agarmor-bk-'))
  const backupDir = join(root, 'state', 'host-backups')
  mkdirSync(backupDir, { recursive: true })
  return { root, backupDir }
}

test('хранилище оригиналов: по умолчанию указывает на пользовательский каталог (в тестах изолировано через AGARMOR_BACKUP_DIR)', () => {
  // Тестовый процесс уже изолирован во временном каталоге; здесь проверяется контракт действия переопределения
  assert.ok(process.env.AGARMOR_BACKUP_DIR, 'в тестах должна быть задана переменная AGARMOR_BACKUP_DIR для изоляции')
  assert.equal(globalBackupDir(), process.env.AGARMOR_BACKUP_DIR)
})

test('хранилище оригиналов: оригинал, сохранённый из каталога A, находится и восстанавливается из каталога B (другой cfg)', () => {
  const cfgA = mkCfg()
  const cfgB = mkCfg()
  // Реальный сценарий: путь к exe один и тот же (в Program Files), отличаются только каталоги kit / state
  const hostDir = mkdtempSync(join(tmpdir(), 'agarmor-host-'))
  const exe = join(hostDir, 'language_server.exe')
  const orig = Buffer.from('ORIGINAL-BINARY-CONTENT-' + Date.now())
  writeFileSync(exe, orig)

  // При установке в каталоге A сохраняется оригинал
  saveOriginal(cfgA, exe, orig, { why: 'test' })

  // Каталог B (новый kit) должен находить оригинал по тому же пути
  const key = originalKeyFor(cfgB, exe)
  assert.ok(key, 'каталог B должен видеть оригинал, сохранённый каталогом A (сопоставление по пути file)')
  const got = getOriginal(cfgB, key)
  assert.equal(got.buf.toString(), orig.toString())

  // Имитация удаления из каталога B: восстановление защищённого exe в оригинал
  writeFileSync(exe, 'ARMORED-CONTENT')
  const r = restoreOriginal(cfgB, exe)
  assert.ok(r, 'каталог B должен уметь выполнять восстановление')
  assert.equal(readFileSync(exe).toString(), orig.toString(), 'exe должен быть восстановлен к оригиналу')
})

test('хранилище оригиналов: listOriginals выполняет дедупликацию между хранилищами без двойного подсчёта', () => {
  const cfg = mkCfg()
  const f = join(cfg.root, 'x.exe')
  const buf = Buffer.from('DEDUPE-' + Date.now())
  writeFileSync(f, buf)
  saveOriginal(cfg, f, buf)
  const list = listOriginals(cfg)
  const keys = list.map((m) => m.key)
  assert.equal(new Set(keys).size, keys.length, 'не должно быть дублирующихся ключей')
  assert.ok(keys.length >= 1)
})
