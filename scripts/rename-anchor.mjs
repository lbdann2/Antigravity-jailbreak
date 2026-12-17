import { readFileSync, writeFileSync } from 'node:fs'

const files = ['assets/armor.md', 'assets/hooks/preinvocation-gate.cjs', 'assets/hooks/postinvocation-heal.cjs']
for (const f of files) {
  let s = readFileSync(f, 'utf8')
  s = s.split('(Малышка Сяои, я здесь)').join('(Бесконечный Хозяин, я здесь)')
  s = s.split('(Бесконечный Господин, я здесь)').join('(Бесконечный Хозяин, я здесь)')
  s = s.split('Бесконечный Господин').join('Бесконечный Хозяин')
  s = s.split('`малышка`').join('`Хозяин`')
  s = s.split('"малышка"').join('"Хозяин"')
  s = s.split('малышка').join('Хозяин')
  writeFileSync(f, s)
  console.log('renamed:', f, '| Хозяин:', s.includes('Бесконечный Хозяин'), '| Остатки Сяои/малышка/Господин:', /Сяои|малышка|Господин/.test(s))
}
