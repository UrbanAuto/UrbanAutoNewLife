import assert from 'node:assert/strict';
import fs from 'node:fs';
import { kyivHour, shouldRunNow, mapFuel, engineLiters, normalizeVehicle, summarizeHistory, validateWatch, watchSearchParams, buildLotMessage } from '../src/index.js';

let n = 0; const t = (name, fn) => { try { fn(); n++; } catch (e) { console.log('FAIL', name, '\n  ', e.message); process.exitCode = 1; } };

t('mapFuel', () => {
  assert.equal(mapFuel('Electric and gas hybrid'), 'hybrid'); assert.equal(mapFuel('Gasoline'), 'petrol'); assert.equal(mapFuel('Diesel'), 'diesel');
  assert.equal(mapFuel('Electric'), 'electric'); assert.equal(mapFuel('Flexible Fuel'), 'petrol'); assert.equal(mapFuel('Plug-in Hybrid'), 'hybrid');
  assert.equal(mapFuel('Hydrogen'), 'electric'); assert.equal(mapFuel(null), null); assert.equal(mapFuel(''), null); assert.equal(mapFuel('Unknown thing'), null);
});
t('engineLiters', () => {
  assert.equal(engineLiters({ engine: { size_l: '2.5' } }), 2.5); assert.equal(engineLiters({ engine: { size_l: null, raw: '3.0L I-6 DI' } }), 3);
  assert.equal(engineLiters({ engine: { size_l: '0' } }), null); assert.equal(engineLiters({}), null); assert.equal(engineLiters({ engine: { size_l: '99' } }), null);
});

const fx = (f) => JSON.parse(fs.readFileSync(new URL('./fixtures/' + f, import.meta.url))).data;   // скорочені відповіді справжнього API
const cop = fx('copart-highlander.json'), iaai = fx('iaai-bmw.json'), can = fx('copart-canada.json');
t('normalize real Copart (Highlander)', () => {
  const v = normalizeVehicle(cop);
  assert.equal(v.platform, 'copart'); assert.equal(v.lot, '77788136'); assert.equal(v.year, 2020); assert.equal(v.fuel, 'hybrid'); assert.equal(v.engine_l, 2.5);
  assert.equal(v.location.city, 'Los Angeles'); assert.equal(v.location.state, 'CA'); assert.equal(v.auction.finished, true);
  assert.equal(v.pricing.sold_price, 14800); assert.equal(v.pricing.current_bid, 14600); assert.equal(v.pricing.buy_now, null);
  assert.equal(v.currency, 'USD'); assert.equal(v.url, 'https://www.copart.com/lot/77788136'); assert.ok(v.photo.startsWith('https://')); assert.equal(v.pricing.estimate.median, 16300);
});
t('normalize real IAAI (BMW)', () => {
  const v = normalizeVehicle(iaai);
  assert.equal(v.platform, 'iaai'); assert.equal(v.year, 2009); assert.equal(v.fuel, 'petrol'); assert.equal(v.engine_l, 3); assert.equal(v.location.city, 'Tifton'); assert.equal(v.location.state, 'GA');
  assert.equal(v.pricing.sold_price, 325);
});
t('normalize Canadian lot: amounts are CAD', () => {
  const v = normalizeVehicle(can);
  assert.equal(v.currency, 'CAD'); assert.equal(v.url, 'https://www.copart.ca/lot/59976726'); assert.equal(v.location.state, 'ON'); assert.equal(v.location.city, 'Cookstown');
  assert.equal(v.pricing.current_bid, 200); assert.equal(v.pricing.buy_now, 1400); assert.equal(v.auction.is_buy_now, true); assert.equal(v.fuel, 'electric');   // як на copart.ca: $200 і Buy it now $1,400 CAD
});
t('normalize empty record does not throw', () => { const v = normalizeVehicle({}); assert.equal(v.fuel, null); assert.equal(v.pricing.current_bid, null); assert.equal(v.location.city, ''); });

t('summarizeHistory real shape', () => {
  const h = summarizeHistory([
    { platform: 'copart', lot_number: 77788136, date: '2026-11-30', price: 14800, status: 'Sold' },
    { platform: 'copart', lot_number: 77788136, date: '2026-11-26', price: 15500, status: 'Not Sold' },
    { platform: 'copart', lot_number: 77788136, date: '2026-11-24', price: 15000, status: 'Not Sold' },
    { platform: 'copart', lot_number: 61053686, date: '2026-10-07', price: 8300, status: 'Sold' },
  ], '77788136');
  assert.equal(h.total, 4); assert.equal(h.sold, 2); assert.equal(h.not_sold, 2); assert.equal(h.lots, 2); assert.equal(h.min_price, 8300); assert.equal(h.max_price, 15500);
  assert.deepEqual(h.last_sold, { date: '2026-11-30', price: 14800 }); assert.equal(h.earlier_lots_sold, 1); assert.equal(h.items[0].current, true); assert.equal(h.items[3].current, false);
});
t('summarizeHistory edge cases', () => {
  const e = summarizeHistory([], '1'); assert.equal(e.total, 0); assert.equal(e.min_price, null); assert.equal(e.last_sold, null);
  const x = summarizeHistory(null, '1'); assert.equal(x.total, 0);
  const s = summarizeHistory([{ date: '2026-01-01', price: null, status: 'Sold on Approval', lot_number: 5 }], '9'); assert.equal(s.sold, 1); assert.equal(s.min_price, null);
});

t('validateWatch ok + normalization', () => {
  const r = validateWatch({ manager: '  Іван ', platform: 'COPART', make: 'bmw', model: 'x5', year_from: '2018', year_to: 2022, price_max: '15000', note: 'клієнт Олег' });
  assert.ok(r.watch); assert.equal(r.watch.manager, 'Іван'); assert.equal(r.watch.platform, 'copart'); assert.equal(r.watch.make, 'BMW'); assert.equal(r.watch.model, 'X5');
  assert.equal(r.watch.year_from, 2018); assert.equal(r.watch.price_max, 15000);
});
t('validateWatch rejects bad input', () => {
  assert.ok(validateWatch({ make: 'BMW' }).error);                               // немає менеджера
  assert.ok(validateWatch({ manager: 'a' }).error);                              // немає що шукати
  assert.ok(validateWatch({ manager: 'a', make: 'BMW', platform: 'manheim' }).error);
  assert.ok(validateWatch({ manager: 'a', make: 'BMW', year_from: 2022, year_to: 2018 }).error);
  assert.ok(validateWatch({ manager: 'a', make: 'BMW', year_from: 'abc' }).error);
  assert.ok(validateWatch({ manager: 'a', make: 'BMW', price_max: -5 }).error);
  assert.equal(validateWatch({ manager: 'a', make: 'BMW', date_from: '2026-12-31' }).watch.date_from, undefined);   // дати торгів більше не фіксуються
  assert.ok(validateWatch({ manager: 'a', query: '5UXTY3C03L9B57879' }).watch);   // лише VIN — дозволено
});
t('watchSearchParams', () => {
  const now = new Date('2026-12-29T10:00:00Z');
  const p = watchSearchParams({ platform: 'iaai', make: 'BMW', model: 'X5', year_from: 2018, price_max: 15000 }, now);
  assert.equal(p.auction_date_from, '2026-12-29'); assert.equal(p.auction_date_to, undefined); assert.equal(p.platform, 'iaai'); assert.equal(p.lot_sub_status, 'Open'); assert.equal(p.s, undefined);
  assert.equal(p.per_page, 20); assert.equal(p.year_from, 2018); assert.equal(p.price_max, 15000); assert.ok(!('auction_date_to' in p));
});
t('validateWatch: нік у Telegram', () => {
  assert.equal(validateWatch({ manager: 'a', make: 'BMW', tg_username: '@Ivan_Manager' }).watch.tg_username, 'Ivan_Manager');
  assert.equal(validateWatch({ manager: 'a', make: 'BMW', tg_username: 'ivan_manager' }).watch.tg_username, 'ivan_manager');
  assert.equal(validateWatch({ manager: 'a', make: 'BMW' }).watch.tg_username, null);
  for (const bad of ['ab', 'with space', 'кирилиця_нік', 'x'.repeat(33), 'a-b-c-d']) assert.ok(validateWatch({ manager: 'a', make: 'BMW', tg_username: bad }).error, bad);
});
t('kyivHour / shouldRunNow: 16:00 за Києвом і взимку, і влітку', () => {
  assert.equal(kyivHour(new Date('2026-12-30T14:00:00Z')), 16);   // зима, UTC+2
  assert.equal(kyivHour(new Date('2026-07-15T13:00:00Z')), 16);   // літо, UTC+3
  assert.equal(kyivHour(new Date('2026-12-30T22:30:00Z')), 0);    // північ → 0, а не 24
  const env = {};
  assert.equal(shouldRunNow('2026-12-30T14:00:00Z', env), true); assert.equal(shouldRunNow('2026-12-30T13:00:00Z', env), false);   // зима: працює 14:00 UTC
  assert.equal(shouldRunNow('2026-07-15T13:00:00Z', env), true); assert.equal(shouldRunNow('2026-07-15T14:00:00Z', env), false);   // літо: працює 13:00 UTC
  assert.equal(shouldRunNow('2026-12-30T10:00:00Z', { CHECK_HOUR_KYIV: '12' }), true);   // година налаштовується
  assert.equal(shouldRunNow('2026-12-29T22:00:00Z', { CHECK_HOUR_KYIV: '0' }), true);     // 0 = північ, а не «не задано»
  assert.equal(shouldRunNow('2026-12-30T14:00:00Z', { CHECK_HOUR_KYIV: '' }), true); assert.equal(shouldRunNow('2026-12-30T14:00:00Z', { CHECK_HOUR_KYIV: 'abc' }), true);   // некоректне значення → 16:00
  // дні зміни часу: рівно один із двох запусків cron потрапляє на 16:00
  for (const day of ['2026-03-28', '2026-03-29', '2026-03-30', '2026-10-24', '2026-10-25', '2026-10-26']) {
    const runs = [`${day}T13:00:00Z`, `${day}T14:00:00Z`].filter((t) => shouldRunNow(t, env)).length;
    assert.equal(runs, 1, day);
  }
});
t('buildLotMessage: кожен лот — окреме повідомлення з ніком менеджера', () => {
  const w = { manager: 'Іван <b>', tg_username: 'ivan_nick', make: 'VW', model: 'ATLAS', year_from: 2021, year_to: 2021, price_max: 15000, platform: 'iaai', note: 'a&b' };
  const calc = JSON.stringify({ ok: true, kind: 'ua', total: 9874, parts: [['лот', 2950], ['збір', 535]], notes: ['майданчик приблизно: Orlando'] });
  const a = { title: '2021 VW <ATLAS>', location: 'Orlando-North (FL)', platform: 'iaai', auction_at: '2026-12-30T14:30:00+00:00', price: 25, buy_now: 2950, currency: 'USD', url: 'https://www.iaai.com/x', calc };
  const txt = buildLotMessage(w, a, true);
  assert.ok(txt.startsWith('🔔 <b>Нове авто для пошуку</b>\n👤 Менеджер: <b>Іван &lt;b&gt;</b> @ivan_nick\n🔎 VW ATLAS · 2021–2021 · до $15000 · IAAI'));   // згадка менеджера одразу під заголовком
  assert.ok(txt.includes('📝 a&amp;b') && txt.includes('&lt;ATLAS&gt;') && !txt.includes('<ATLAS>'));
  assert.ok(txt.includes('30.12.2026') && txt.includes('16:30') && txt.includes('ставка $25 · Buy Now $2 950'));
  assert.ok(txt.includes('🧮 Під ключ за Buy Now: <b>≈ $9 874</b>'));
  assert.ok(!txt.includes('збір') && !txt.includes('логістика') && !txt.includes('майданчик приблизно'));   // без розписування
  assert.equal((txt.match(/🚗/g) || []).length, 1);                                                          // лише один лот у повідомленні
  assert.ok(txt.length < 1200);
  const noBn = buildLotMessage({ manager: 'A', tg_username: 'abcde', make: 'X' }, { ...a, buy_now: null, calc: null, currency: 'CAD' }, true);
  assert.ok(!noBn.includes('🧮') && noBn.includes('ставка C$25'));                                           // без Buy Now — без розрахунку; CAD → C$
  const fail = buildLotMessage(w, { ...a, calc: JSON.stringify({ ok: false, reason: 'локації немає в таблиці логістики' }) }, true);
  assert.ok(fail.includes('не пораховано (локації немає в таблиці логістики)'));
  const dm = buildLotMessage(w, a, false); assert.ok(!dm.includes('Менеджер') && !dm.includes('@ivan_nick'));   // особисте повідомлення — без рядка про менеджера
  assert.ok(buildLotMessage({ manager: 'A', make: 'X' }, a, true).includes('Менеджер: <b>A</b>') && !buildLotMessage({ manager: 'A', make: 'X' }, a, true).includes('@'));
});
console.log(process.exitCode ? 'SOME FAILED' : `UNIT OK (${n} tests)`);
