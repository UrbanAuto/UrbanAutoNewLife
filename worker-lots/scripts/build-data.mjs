/* Генерує src/data.js — таблиці логістики, псевдоніми Copart і дані Канади — з файлів сайту (js/data/*.js).
 * Запуск: node scripts/build-data.mjs   (після будь-якої зміни цін/локацій на сайті; тест перевіряє, що файл не застарів) */
import fs from 'node:fs';

const D = new URL('../../js/data/', import.meta.url);
function load(file) {
  const win = {};
  new Function('window', fs.readFileSync(new URL(file, D), 'utf8'))(win);
  return win;
}
const cop = load('copart-data.js'), iaai = load('iaai-data.js'), man = load('manheim-data.js'), al = load('copart-aliases.js'), ca = load('ca-data.js');
const data = {
  LOGISTICS: { copart: cop.COPART_LOGISTICS, iaai: iaai.IAAI_LOGISTICS, manheim: man.MANHEIM_LOGISTICS },
  COPART_ALIASES: al.COPART_ALIASES,
  CA_FEES: ca.CA_FEES,
  CA_YARDS: ca.CA_YARDS,
};
const out = '/* ЗГЕНЕРОВАНО скриптом scripts/build-data.mjs з js/data/*.js — не редагуйте вручну. */\n' +
  Object.entries(data).map(([k, v]) => `export const ${k} = ${JSON.stringify(v)};\n`).join('');
fs.writeFileSync(new URL('../src/data.js', import.meta.url), out);
console.log('src/data.js', out.length, 'bytes');
