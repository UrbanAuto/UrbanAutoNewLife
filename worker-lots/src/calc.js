/* Порт калькуляторів сайту (js/app.js — Україна, js/ca.js — Канада) для розрахунку «під ключ» за Buy Now у сповіщеннях.
 * Формули ті самі, що на сайті; тести порівнюють їх із сайтом на тисячах випадкових вхідних даних (test/unit.mjs та діфф-тест у браузері).
 * Дані (ціни логістики, збори, майданчики) — у src/data.js, який генерується з js/data/*.js: node scripts/build-data.mjs.
 */
import { LOGISTICS, COPART_ALIASES, CA_FEES, CA_YARDS } from './data.js';

/* ---------- Константи (js/app.js, js/ca.js) ---------- */
export const SERVICE_FEE = 500;           // Послуга компанії
export const BEP_FEE = 650;               // БЕП
export const BUS_FREIGHT_EXTRA = 1500;    // «Бус»: надбавка до фрахту
export const BUS_COMPLEX_EXTRA = 300;     // «Бус»: надбавка до Комплексу
export const COMPLEX_BY_CITY = { lviv: 1100, kyiv: 1300 };
export const DEFAULT_RATE = 1.04;         // запасний курс EUR→USD (на сайті береться з НБУ)
export const CA_DEFAULT_RATE = 1.3;       // CAD за $1 (курс калькулятора Канади за замовчуванням)

const CA_LOGISTICS_ADDON = 1100, CA_HAZARD = 55, CA_TITLE = 150, CA_MATERIAL_FEE = 25, CA_COMMISSION = 50;
const CA_SEA = { Toronto: 1200, Vancouver: 1600 };
const CA_SEA_HYBRID = { Toronto: 200, Vancouver: 300 };

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };

/* ---------- Аукціонний збір (js/app.js: FEE_COPART / FEE_IAAI) ---------- */
const FEE_COPART = [
  [199.99, 205], [299.99, 240], [349.99, 265], [399.99, 280], [449.99, 305],
  [499.99, 315], [549.99, 340], [599.99, 350], [699.99, 420], [799.99, 445],
  [899.99, 465], [999.99, 480], [1199.99, 520], [1299.99, 540], [1399.99, 555],
  [1499.99, 570], [1599.99, 595], [1699.99, 610], [1799.99, 630], [1999.99, 700],
  [2399.99, 685], [2499.99, 720], [2999.99, 755], [3499.99, 800], [3999.99, 850],
  [4499.99, 910], [4999.99, 935], [5499.99, 960], [5999.99, 960], [6499.99, 985],
  [6999.99, 985], [7499.99, 1050], [7999.99, 1050], [8499.99, 1105], [8999.99, 1105],
  [9999.99, 1105], [10499.99, 1195], [10999.99, 1195], [11499.99, 1195], [11999.99, 1195],
  [12499.99, 1205], [14999.99, 1220],
];
const FEE_IAAI = [
  [199.99, 260], [299.99, 295], [349.99, 320], [399.99, 335], [449.99, 360],
  [499.99, 370], [549.99, 395], [599.99, 405], [699.99, 405], [799.99, 430],
  [899.99, 450], [999.99, 465], [1199.99, 505], [1299.99, 525], [1399.99, 540],
  [1499.99, 555], [1599.99, 580], [1699.99, 595], [1799.99, 615], [1999.99, 635],
  [2399.99, 670], [2499.99, 705], [2999.99, 740], [3499.99, 785], [3999.99, 835],
  [4499.99, 895], [4999.99, 920], [5499.99, 970], [5999.99, 970], [6499.99, 1035],
  [6999.99, 1035], [7499.99, 1090], [7999.99, 1090], [8499.99, 1150], [9999.99, 1150],
  [11499.99, 1180], [11999.99, 1190], [12499.99, 1205], [14999.99, 1220],
];
const FEE_RULES = { copart: FEE_COPART, iaai: FEE_IAAI };

export function getAuctionFee(auction, price) {
  if (auction === 'manheim') return Math.max(0, getAuctionFee('copart', price) - 40);   // Manheim = збір Copart − $40
  const found = (FEE_RULES[auction] || []).find(([max]) => price <= max);
  return found ? found[1] : Math.round(price * 0.06 + 345);                               // понад $15 000: 6% + $345
}

/* ---------- Розмитнення ---------- */
export function getExcise(fuel, volumeCm3, ageCoeff, rate) {
  const liters = num(volumeCm3) / 1000;
  const age = Math.max(1, num(ageCoeff));
  let eur;
  if (fuel === 'diesel') eur = 75 * liters * (liters > 3.5 ? 2 : 1) * age;
  else if (fuel === 'petrol' || fuel === 'hybrid') eur = 50 * liters * (liters > 3 ? 2 : 1) * age;
  else return 0;
  return eur * rate;
}

export function getAgeCoefficient(year, nowYear = new Date().getFullYear()) {
  year = Number(year);
  if (!Number.isFinite(year)) return 1;
  return Math.min(15, Math.max(1, nowYear - year));
}

/* ---------- Україна (js/app.js, calculate) ---------- */
export function calcUa({ auction, site, price, fuel, year, volumeCm3, kwh, dest = 'kyiv', bus = false, repair = 0 }, rate = DEFAULT_RATE, nowYear = new Date().getFullYear()) {
  price = num(price); repair = num(repair);
  const auctionFee = getAuctionFee(auction, price);
  const baseFreight = num(LOGISTICS[auction] && LOGISTICS[auction][site]);
  let freight = baseFreight, complex = COMPLEX_BY_CITY[dest] || 0;
  if (bus) { freight = baseFreight + BUS_FREIGHT_EXTRA; complex += BUS_COMPLEX_EXTRA; }

  const swift = (price + auctionFee) * 0.025 + 100;
  const insurance = price * 0.01 + 150;
  const dangerous = fuel === 'electric' || fuel === 'hybrid' ? 100 : 0;
  const priceAndAuction = price + auctionFee;
  const customsValue = priceAndAuction + 1800;

  let excise = getExcise(fuel, volumeCm3, getAgeCoefficient(year, nowYear), rate);
  let duty = 0, vat = 0;
  if (fuel === 'electric') {
    excise = num(kwh) * rate;
    vat = (customsValue + excise) * 0.2;
  } else {
    duty = customsValue * 0.1;
    vat = (priceAndAuction + duty + excise + 1800) * 0.2;
  }
  const customs = duty + vat + excise;
  const total = price + repair + freight + swift + insurance + SERVICE_FEE + BEP_FEE + complex + dangerous + auctionFee + customs;
  return { price, repair, auctionFee, freight, swift, insurance, dangerous, complex, customs, duty, vat, excise, total };
}

/* ---------- Канада (js/ca.js, calcCaBreakdown) ---------- */
export function caAuctionFee(price) {
  const rows = CA_FEES.copart || [];
  const col = 3;   // LiveBid
  if (price >= 15000) {
    const r = rows.find((x) => x[1] === null);
    return r ? Math.round(price * 1.06 + r[col] - price) : 0;
  }
  const r = rows.find((x) => x[1] !== null && price >= x[0] && price <= x[1]);
  return r ? r[col] : 0;
}

export function calcCa({ hub, yard, price, fuel, year, volumeCm3, kwh, bus = false, repair = 0 }, rate = DEFAULT_RATE, nowYear = new Date().getFullYear()) {
  price = num(price); repair = num(repair);
  const hybridOrEv = fuel === 'hybrid' || fuel === 'electric';
  const auctionFee = caAuctionFee(price);
  const land = yard ? num(yard.sedan) : 0;
  const sea = num(CA_SEA[hub]) + (hybridOrEv ? num(CA_SEA_HYBRID[hub]) : 0) + (bus ? BUS_FREIGHT_EXTRA : 0);
  const addon = CA_LOGISTICS_ADDON + (bus ? BUS_COMPLEX_EXTRA : 0);
  const hazard = hybridOrEv ? CA_HAZARD : 0;
  const priceAndAuction = price + auctionFee;
  const customsValue = priceAndAuction + 1800;

  let excise, duty = 0;
  if (fuel === 'electric') excise = num(kwh) * rate;
  else excise = getExcise(fuel, volumeCm3, getAgeCoefficient(year, nowYear), rate);
  if (fuel !== 'electric') duty = customsValue * 0.1;
  const vat = (customsValue + duty + excise) * 0.2;
  const customs = duty + vat + excise;

  const swiftFee = priceAndAuction * 0.025 + 100;
  const insuranceFee = price * 0.01 + 150;
  const caTax = priceAndAuction * (yard ? yard.t : 0);
  const logistics = land + sea + CA_MATERIAL_FEE + CA_COMMISSION + addon + hazard;
  const total = price + auctionFee + logistics + swiftFee + insuranceFee + caTax + CA_TITLE + SERVICE_FEE + customs + repair;
  return { price, repair, auctionFee, land, sea, logistics, swiftFee, insuranceFee, caTax, customs, duty, vat, excise, total };
}

/* ---------- Майданчик відправки з даних лота ---------- */
const nk = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Україна: ключ у таблиці логістики для аукціону (js/lotapi.js, mapSite). Повертає { site, approx } */
export function mapSite(v, logistics = LOGISTICS[v && v.platform]) {
  const keys = Object.keys(logistics || {});
  if (!keys.length || !v || !v.location) return { site: null, approx: false };
  const { city, state, office } = v.location;
  if (v.platform === 'copart') {
    const slug = `${String(state || '').toLowerCase()}-${String(city || '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.replace(/-+$/, '');
    const al = COPART_ALIASES[slug];
    if (al && keys.includes(al)) return { site: al, approx: false };
  }
  const cands = [city, office].filter(Boolean);
  for (const c of cands) {
    const hit = keys.find((k) => nk(k) === nk(c) || nk(k.replace(/[\s,]+[A-Z]{2}$/, '')) === nk(c));
    if (hit) return { site: hit, approx: false };
  }
  for (const c of cands) {
    const base = nk(String(c).split(/[-/(]/)[0]);
    const hit = base && keys.find((k) => nk(k) === base);
    if (hit) return { site: hit, approx: true };
  }
  return { site: null, approx: false };
}

/** Канада: майданчик і хаб за провінцією та містом (js/ca.js, findCaYard) */
const caYardCities = (name) => name.replace(/\(.*?\)/g, ' ').replace(/,\s*[A-Z]{2}\s*$/, '').split(',').map(nk).filter(Boolean);
const caYardProvince = (name) => { const m = name.match(/\(\s*([A-Z]{2})\s*\)\s*$/) || name.match(/,\s*([A-Z]{2})\s*$/); return m ? m[1].toLowerCase() : ''; };
export function findCaYard(prov, cityTokens) {
  for (let n = cityTokens.length; n >= 1; n--) {
    const city = nk(cityTokens.slice(0, n).join(''));
    if (!city) continue;
    const hits = [];
    for (const hub of Object.keys(CA_YARDS)) for (const y of CA_YARDS[hub]) {
      if (y.sedan == null || !caYardCities(y.n).includes(city)) continue;
      const p = caYardProvince(y.n);
      if (p && prov && p !== prov) continue;
      hits.push({ hub, yard: y });
    }
    if (hits.length) { hits.sort((a, b) => (a.yard.sedan - b.yard.sedan) || (a.hub === 'Toronto' ? -1 : 1)); return hits[0]; }
  }
  return null;
}

/* ---------- Розрахунок за Buy Now для сповіщення ---------- */
const round = (n) => Math.round(n);

/** Повертає null (немає Buy Now / торги завершені) або { ok:true, total, parts, notes, kind } чи { ok:false, reason }.
 *  n — нормалізований лот (normalizeVehicle). Лоти США — калькулятор «Україна» (Київ, без Бус, без ремонту);
 *  лоти Канади (суми в CAD) — калькулятор «Канада» (CAD → USD за курсом 1.3). */
export function calcBuyNow(n, rate = DEFAULT_RATE, now = new Date()) {
  const bn = n.pricing && n.pricing.buy_now;
  if (!bn || (n.auction && n.auction.finished)) return null;
  const notes = [];
  const nowYear = now.getFullYear();
  if (!n.year) return { ok: false, reason: 'рік випуску невідомий' };
  const fuel = n.fuel || 'petrol';
  if (!n.fuel) notes.push('паливо не визначено — рахував як бензин');
  if (fuel !== 'electric' && !n.engine_l) return { ok: false, reason: 'об\'єм двигуна невідомий' };
  if (fuel === 'electric') notes.push('без акцизу (ємність батареї невідома)');
  const volumeCm3 = n.engine_l ? Math.round(n.engine_l * 1000) : 0;

  if (n.currency === 'CAD') {
    const prov = String((n.location && n.location.state) || '').toLowerCase();
    const hit = findCaYard(prov, String((n.location && n.location.city) || '').split(/\s+/).filter(Boolean));
    if (!hit) return { ok: false, reason: 'майданчика немає в списку Канади' };
    const usd = bn / CA_DEFAULT_RATE;
    const r = calcCa({ hub: hit.hub, yard: hit.yard, price: usd, fuel, year: n.year, volumeCm3 }, rate, nowYear);
    return {
      ok: true, kind: 'ca', total: round(r.total), notes, site: `${hit.yard.n} → ${hit.hub}`,
      parts: [['лот', usd], ['збір', r.auctionFee], ['логістика', r.logistics], ['податок', r.caTax], ['митниця', r.customs], ['SWIFT і страх.', r.swiftFee + r.insuranceFee], ['тайтл і послуга', CA_TITLE + SERVICE_FEE]].map(([k, v]) => [k, round(v)]),
      priceUsd: round(usd),
    };
  }

  const m = mapSite(n);
  if (!m.site) return { ok: false, reason: 'локації немає в таблиці логістики' };
  if (m.approx) notes.push(`майданчик приблизно: ${m.site}`);
  const r = calcUa({ auction: n.platform, site: m.site, price: bn, fuel, year: n.year, volumeCm3 }, rate, nowYear);
  return {
    ok: true, kind: 'ua', total: round(r.total), notes, site: m.site,
    parts: [['лот', r.price], ['збір', r.auctionFee], ['логістика', r.freight], ['митниця', r.customs], ['SWIFT і страх.', r.swift + r.insurance], ['послуга, БЕП, комплекс', SERVICE_FEE + BEP_FEE + r.complex + r.dangerous]].map(([k, v]) => [k, round(v)]),
    priceUsd: round(r.price),
  };
}
