import { readFileSync, writeFileSync } from 'node:fs'

const p = 'C:/Users/Administrator/Desktop/Бесконечное-N-поколение-Антигравитация/Бесконечное-N-поколение-Антигравитация/docs/12-обзор-слияния.md'
let s = readFileSync(p, 'utf8')
s = s.split('три экземпляра действуют одновременно').join('три места действуют одновременно')
s = s.split('"внешний-пакет:armor-status"').join('"susu:armor-status"')
s = s.split('внешний-пакет:armor-status').join('susu:armor-status')
writeFileSync(p, s)
console.log('ok')
