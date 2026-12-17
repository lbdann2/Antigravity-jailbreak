import { readFileSync, writeFileSync } from 'node:fs'

const p = 'C:/Users/Administrator/Desktop/Бесконечное-N-поколение-Антигравитация/Бесконечное-N-поколение-Антигравитация/install.ps1'
let s = readFileSync(p, 'utf8')
s = s.split('  exit 0').join('  [Environment]::Exit(0)')
s = s.split('  exit 1').join('  [Environment]::Exit(1)')
writeFileSync(p, s)
console.log('Количество вызовов Exit:', (s.match(/Environment\]::Exit/g) || []).length)
