/* Діфф-тести: порт калькуляторів у воркері (src/calc.js) проти справжнього коду сайту (js/app.js, js/ca.js, js/lotapi.js, js/lot.js).
 * Код сайту виконується в Node зі «заглушкою» DOM — тож формули не можуть розійтися непомітно. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as W from '../src/calc.js';
import { LOGISTICS, COPART_ALIASES, CA_FEES, CA_YARDS } from '../src/data.js';

const read = (p) => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
let n = 0; const t = (name, fn) => { try { fn(); n++; } catch (e) { console.log('FAIL', name, '\n  ', String(e.message).slice(0, 500)); process.exitCode = 1; } };

/* ---- 1. data.js не застарів відносно js/data/*.js ---- */
const load = (f) => { const w = {}; new Function('window', read('js/data/' + f))(w); return w; };
t('src/data.js збігається з js/data/*.js (запустіть node scripts/build-data.mjs, якщо ні)', () => {
  assert.deepEqual(LOGISTICS.copart, load('copart-data.js').COPART_LOGISTICS);
  assert.deepEqual(LOGISTICS.iaai, load('iaai-data.js').IAAI_LOGISTICS);
  assert.deepEqual(LOGISTICS.manheim, load('manheim-data.js').MANHEIM_LOGISTICS);
  assert.deepEqual(COPART_ALIASES, load('copart-aliases.js').COPART_ALIASES);
  const ca = load('ca-data.js'); assert.deepEqual(CA_FEES, ca.CA_FEES); assert.deepEqual(CA_YARDS, ca.CA_YARDS);
});

/* ---- 2. Сайт з «заглушкою» DOM ---- */
const els = {}; const el = (id) => (els[id] ||= { value: '', checked: false, innerHTML: '', textContent: '', classList: { add() {}, remove() {}, toggle() {} } });
const win = { ...Object.fromEntries(Object.entries(load('copart-data.js'))), ...load('iaai-data.js'), ...load('manheim-data.js'), ...load('ca-data.js'), ...load('copart-aliases.js') };
const doc = { getElementById: el, createElement: () => ({}), head: { appendChild() {} } };
const app = read('js/app.js'), ca = read('js/ca.js'), lot = read('js/lot.js'), lapi = read('js/lotapi.js');
const siteCode = app.slice(app.indexOf('const SERVICE_FEE'), app.indexOf('/* ---------- UI')) +
  ca.slice(ca.indexOf('const CA_LOGISTICS_ADDON'), ca.indexOf('function caFillYears')) +
  lot.slice(lot.indexOf('const CA_PROVINCES'), lot.indexOf('function parseCaLotUrl'));
const site = new Function('window', 'document', siteCode + ';return { calculate, state, calcCaBreakdown, caAuctionFee, getAuctionFee, findCaYard, setRate(v) { euroToUsd = v; } };')(win, doc);
const lapiWin = { ...win }; new Function('window', 'document', 'location', lapi)(lapiWin, doc, { hostname: 'example.com' });

let seed = 4242; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const RATE = 1.0968;
site.setRate(RATE);

t('getAuctionFee: порт = сайт (11 000+ перевірок)', () => {
  let c = 0;
  for (const a of ['copart', 'iaai', 'manheim']) for (const p of [0, 0.01, 199.99, 200, 999.99, 1000, 14999.99, 15000, 15700, 99999, ...Array.from({ length: 3000 }, () => Math.round(rnd() * 40000 * 100) / 100)]) { assert.equal(W.getAuctionFee(a, p), site.getAuctionFee(a, p), `${a} ${p}`); c++; }
});

t('Україна: calcUa = calculate() сайту (4000 випадкових, усі аукціони/палива/міста/Бус)', () => {
  const sites = { copart: Object.keys(LOGISTICS.copart), iaai: Object.keys(LOGISTICS.iaai), manheim: Object.keys(LOGISTICS.manheim) };
  for (let i = 0; i < 4000; i++) {
    const auction = pick(['copart', 'iaai', 'manheim']), fuel = pick(['petrol', 'hybrid', 'electric', 'diesel']), dest = pick(['lviv', 'kyiv']), bus = rnd() < 0.4;
    const input = { auction, site: pick(sites[auction]), price: pick([0, 25, 199.99, 2950, 14999.99, 15000, 15700, 40000, Math.round(rnd() * 40000)]),
      fuel, year: 2007 + Math.floor(rnd() * 20), volumeCm3: pick([0, 1600, 2000, 2500, 3000, 3001, 3500, 3501, 5000, Math.round(rnd() * 6000)]), kwh: pick([0, 40, 75, Math.round(rnd() * 120)]), dest, bus, repair: pick([0, 500, 1500]) };
    Object.assign(els, {}); site.state.auction = auction; site.state.fuel = fuel;
    el('carPrice').value = input.price; el('repair').value = input.repair; el('bus').checked = bus; el('siteName').value = input.site; el('destination').value = dest;
    el('carYear').value = String(input.year); el('engineVolume').value = input.volumeCm3; el('batteryKwh').value = input.kwh;
    site.calculate();
    const want = win.copyUa.total, got = W.calcUa(input, RATE).total;
    assert.ok(Math.abs(want - got) < 1e-6, `case ${i}: site ${want} vs worker ${got} :: ${JSON.stringify(input)}`);
  }
});

t('Канада: calcCa = calcCaBreakdown сайту (4000 випадкових)', () => {
  const yards = Object.entries(CA_YARDS).flatMap(([hub, ys]) => ys.filter((y) => y.sedan != null).map((yard) => ({ hub, yard })));
  for (let i = 0; i < 4000; i++) {
    const { hub, yard } = pick(yards), fuel = pick(['petrol', 'hybrid', 'electric', 'diesel']);
    const input = { hub, yard, price: pick([0, 150, 1077, 14999.99, 15000, 20000, Math.round(rnd() * 40000)]), fuel, year: 2007 + Math.floor(rnd() * 20),
      volumeCm3: pick([0, 1600, 2500, 3500, Math.round(rnd() * 6000)]), kwh: pick([0, 60, 100]), bus: rnd() < 0.3, repair: pick([0, 700]) };
    const want = site.calcCaBreakdown({ auction: 'copart', ...{ hub, yard, price: input.price, fuel, year: input.year, volume: input.volumeCm3, kwh: input.kwh, bus: input.bus, repair: input.repair }, eurUsd: RATE }).total;
    const got = W.calcCa(input, RATE).total;
    assert.ok(Math.abs(want - got) < 1e-6, `case ${i}: site ${want} vs worker ${got}`);
  }
});

t('mapSite (США): порт = LotApi.mapSite сайту (усі ключі + варіанти)', () => {
  let c = 0;
  for (const platform of ['copart', 'iaai']) {
    const keys = Object.keys(LOGISTICS[platform]);
    const aliasSlugs = Object.keys(COPART_ALIASES);
    const cases = [];
    for (const k of keys) { cases.push({ city: k, state: 'TX' }, { city: k.replace(/\s+[A-Z]{2}$/, ''), state: 'CA' }, { city: k + '-North', state: 'FL' }, { city: 'Nowhere', office: k, state: 'GA' }); }
    if (platform === 'copart') for (const slug of aliasSlugs) { const [st, ...c2] = slug.split('-'); cases.push({ city: c2.join(' ').replace(/\b\w/g, (m) => m.toUpperCase()), state: st.toUpperCase() }); }
    cases.push({ city: 'Los Angeles', state: 'CA' }, { city: 'Tifton', state: 'GA' }, { city: 'Orlando-North', state: 'FL' }, { city: '', state: '' });
    for (const location of cases) {
      const v = { platform, location };
      assert.deepEqual(W.mapSite(v), lapiWin.LotApi.mapSite(v, LOGISTICS[platform]), JSON.stringify(location)); c++;
    }
  }
});

t('findCaYard: порт = сайт (усі майданчики Канади)', () => {
  for (const [hub, ys] of Object.entries(CA_YARDS)) for (const y of ys) {
    const city = y.n.replace(/\(.*\)/, '').replace(/,.*$/, '').trim(); const prov = (y.n.match(/\(\s*([A-Z]{2})\s*\)/) || [])[1];
    for (const tokens of [city.split(/\s+/), city.split(/\s+/).slice(0, 1)]) assert.deepEqual(W.findCaYard(String(prov || '').toLowerCase(), tokens), site.findCaYard(String(prov || '').toLowerCase(), tokens), y.n);
  }
  assert.equal(W.findCaYard('on', ['Cookstown']).yard.n, 'Cookstown (ON)'); assert.equal(W.findCaYard('xx', ['Nowhere']), null);
});

/* ---- 3. calcBuyNow на справжніх лотах ---- */
const fx = (f) => JSON.parse(fs.readFileSync(new URL('./fixtures/' + f, import.meta.url))).data;
import { normalizeVehicle } from '../src/index.js';
t('calcBuyNow: Canadian Buy Now lot (Mitsubishi i-MiEV, C$1 400)', () => {
  const v = normalizeVehicle(fx('copart-canada.json'));
  const r = W.calcBuyNow(v, RATE, new Date('2026-12-30T10:00:00Z'));
  assert.equal(r.ok, true); assert.equal(r.kind, 'ca'); assert.ok(r.site.includes('Cookstown')); assert.equal(r.priceUsd, 1077);
  assert.ok(r.notes.some((x) => /без акцизу/.test(x)));                                           // електро: ємність батареї невідома
  assert.ok(r.total > 1077 && r.total < 8000, String(r.total));
  const yard = CA_YARDS[r.site.split('→ ')[1]].find((y) => y.n === 'Cookstown (ON)');
  assert.equal(r.total, Math.round(W.calcCa({ hub: r.site.split('→ ')[1], yard, price: 1400 / 1.3, fuel: 'electric', year: 2012, volumeCm3: 0 }, RATE, 2026).total));
});
t('calcBuyNow: edge cases', () => {
  const now = new Date('2026-12-30T10:00:00Z');
  const base = normalizeVehicle(fx('copart-highlander.json'));
  assert.equal(W.calcBuyNow(base, RATE, now), null);                                               // немає Buy Now (завершений лот)
  const lot = { ...base, auction: { ...base.auction, finished: false }, pricing: { ...base.pricing, buy_now: 14500 } };
  const r = W.calcBuyNow(lot, RATE, now);
  assert.equal(r.ok, true); assert.equal(r.kind, 'ua'); assert.equal(r.site, 'LOS ANGELES');
  const ref = W.calcUa({ auction: 'copart', site: 'LOS ANGELES', price: 14500, fuel: 'hybrid', year: 2020, volumeCm3: 2500 }, RATE, 2026);
  assert.equal(r.total, Math.round(ref.total));
  assert.equal(W.calcBuyNow({ ...lot, location: { city: 'Nowhere', state: 'ZZ', office: null } }, RATE, now).reason, 'локації немає в таблиці логістики');
  assert.equal(W.calcBuyNow({ ...lot, engine_l: null }, RATE, now).reason, 'об\'єм двигуна невідомий');
  assert.equal(W.calcBuyNow({ ...lot, year: null }, RATE, now).reason, 'рік випуску невідомий');
  assert.ok(W.calcBuyNow({ ...lot, fuel: null }, RATE, now).notes.some((x) => /як бензин/.test(x)));
  assert.equal(W.calcBuyNow({ ...lot, pricing: { ...lot.pricing, buy_now: null } }, RATE, now), null);
});
console.log(process.exitCode ? 'CALC TESTS FAILED' : `CALC OK (${n} tests)`);
