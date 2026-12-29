/* Cloudflare Worker «urban-auto-lots»
 *  • GET  /lot?url=…       — дані лота Copart/IAAI за посиланням (Apibara.tech): ставка, Buy Now, характеристики, історія торгів
 *  • GET/POST/DELETE /watches — закріплені пошуки менеджерів (хто яке авто шукає)
 *  • POST /managers/link   — посилання для підключення Telegram менеджера
 *  • POST /tg/webhook      — вхідні повідомлення Telegram-бота (/start <код>)
 *  • scheduled()           — щогодини перевіряє пошуки й шле сповіщення в Telegram, коли знайдено авто з датою торгів
 *
 * Ключ Apibara лежить у секреті APIBARA_KEY і ніколи не потрапляє в браузер.
 * Документація API: https://apibara.tech/en/products/vehicle-auction-data-api/docs
 */

import { calcBuyNow, DEFAULT_RATE } from './calc.js';

const DEFAULT_API = 'https://apibara.tech/api/v1/vehicle-auction';
const DEFAULT_TG = 'https://api.telegram.org';
const LOT_HOSTS = ['copart.com', 'copart.ca', 'iaai.com'];
// Для лотів Канади Apibara повертає суми в канадських доларах (на copart.ca той самий лот показує ті самі числа в CAD)
const CA_PROVINCES = new Set(['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT']);

/* ---------- Відповіді, CORS, доступ ---------- */
export function originAllowed(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  return {
    'Access-Control-Allow-Origin': originAllowed(request, env) ? origin : 'null',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Team-Code',
    Vary: 'Origin',
  };
}

const json = (body, status, cors) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json; charset=utf-8' } });

const fail = (status, code, message, cors) => json({ ok: false, error: code, message }, status, cors);

function safeEq(code, want) {
  code = String(code || ''); want = String(want || '');
  if (!want || code.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= code.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}
/** 'admin' (код адміністратора — бачить усе й може видаляти), 'team' (код менеджерів — перегляд і додавання пошуків) або null */
function accessLevel(request, env) {
  const code = request.headers.get('X-Team-Code') || '';
  if (safeEq(code, env.ADMIN_CODE)) return 'admin';
  if (safeEq(code, env.TEAM_CODE)) return 'team';
  return null;
}
const teamOk = (request, env) => accessLevel(request, env) !== null;
const adminOk = (request, env) => accessLevel(request, env) === 'admin';
const MAX_WATCHES_PER_MANAGER = 30, MAX_WATCHES_TOTAL = 200;   // захист від зловживань простим кодом менеджерів

/* ---------- Apibara ---------- */
async function apibara(env, path, params = {}) {
  if (!env.APIBARA_KEY) { const e = new Error('Не налаштований ключ Apibara'); e.status = 500; e.code = 'no_key'; throw e; }
  const u = new URL((env.APIBARA_BASE || DEFAULT_API) + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  const res = await fetch(u, { headers: { Accept: 'application/json', 'X-API-Key': env.APIBARA_KEY } });
  let body = null;
  try { body = await res.json(); } catch (e) { /* не JSON */ }
  if (!res.ok || !body || body.ok === false) {
    const err = new Error((body && body.message) || `Apibara ${res.status}`);
    err.status = res.status;
    err.code = res.status === 404 ? 'not_found' : res.status === 401 ? 'api_auth' : res.status === 429 ? 'api_quota' : res.status === 422 ? 'bad_request' : 'api_error';
    throw err;
  }
  return body;
}

/* ---------- Нормалізація даних лота ---------- */
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

/** Паливо Apibara → наші значення калькулятора: petrol | hybrid | electric | diesel (null — невідомо) */
export function mapFuel(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return null;
  if (s.includes('hybrid') || s.includes('plug')) return 'hybrid';
  if (s.includes('electric') && (s.includes('gas') || s.includes('fuel'))) return 'hybrid';
  if (s.includes('electric') || s.includes('hydrogen')) return 'electric';
  if (s.includes('diesel')) return 'diesel';
  if (s.includes('gas') || s.includes('flex') || s.includes('petrol')) return 'petrol';
  return null;
}

export function engineLiters(specs) {
  const e = (specs && specs.engine) || {};
  let l = Number(e.size_l);
  if (!(l > 0)) { const m = String(e.raw || '').match(/(\d\.\d)\s*L/i); l = m ? Number(m[1]) : NaN; }
  return l > 0 && l < 12 ? l : null;
}

export function normalizeVehicle(v) {
  const a = v.auction || {}, p = v.pricing || {}, loc = v.location || {}, f = v.facility || {}, s = v.vehicle_specs || {}, c = v.condition || {};
  const display = String(loc.display || '');
  const m = display.match(/^(.*?)\s*\(\s*([A-Za-z]{2})\s*\)\s*$/);
  const lot = String(v.lot_number || '');
  const state = m ? m[2].toUpperCase() : String(f.state || '').toUpperCase();
  const itemId = v.details && v.details.auction_information && v.details.auction_information.itemID;
  const media = v.media || {};
  const finished = a.state === 'finished';
  const sold = num(p.sale_price_usd) || num(p.last_sold_price_usd);
  return {
    platform: v.platform, lot, vin: v.vin || null, title: v.title || '', year: v.year || null, make: v.make || null, model: v.model || null,
    fuel_raw: s.fuel_type || null, fuel: mapFuel(s.fuel_type), engine_l: engineLiters(s), engine_raw: (s.engine && s.engine.raw) || null,
    drive: s.drive_type || null, color: s.exterior_color || null, odometer_mi: (v.odometer && v.odometer.mi) || null,
    damage: c.primary_damage || null, runs: (c.run_condition && c.run_condition.label) || null, has_key: c.has_key ?? null,
    currency: CA_PROVINCES.has(state) ? 'CAD' : 'USD',
    location: { display, city: m ? m[1].trim() : display, state, office: f.office_name || null, send_from: loc.send_from || null },
    auction: {
      state: a.state || null, phase: a.phase_label || null, date: a.auction_at || null, finished,
      is_buy_now: !!a.is_buy_now, is_upcoming: !!a.is_upcoming, is_timed: !!a.is_timed, date_pending: !!a.auction_date_pending,
      outcome: a.outcome_status || a.last_sold_status || null,
    },
    pricing: {
      current_bid: num(p.current_bid_usd), buy_now: num(p.buy_now_usd), sold_price: finished ? sold : null, last_sold: num(p.last_sold_price_usd),
      estimate: p.estimated_cost ? { from: p.estimated_cost.from, to: p.estimated_cost.to, median: p.estimated_cost.median } : null,
    },
    photo: (media.thumbs && media.thumbs[0]) || (media.items && media.items[0] && media.items[0].thumb) || null,
    url: v.platform === 'copart' ? (lot ? `https://www.copart.${CA_PROVINCES.has(state) ? 'ca' : 'com'}/lot/${lot}` : null) : (itemId ? `https://www.iaai.com/VehicleDetail/${itemId}~US` : null),
  };
}

/** Коротка історія: скільки разів лот виходив на торги, скільки продавався, діапазон цін */
export function summarizeHistory(items, currentLot) {
  const rows = (Array.isArray(items) ? items : []).map((i) => ({
    date: i.date || null, price: num(i.price), status: String(i.status || ''), lot: String(i.lot_number || ''), platform: i.platform || null,
    sold: /^(sold|pure sale)/i.test(String(i.status || '')),
  })).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const priced = rows.filter((r) => r.price);
  const soldRows = rows.filter((r) => r.sold);
  const earlier = rows.filter((r) => r.lot !== String(currentLot || ''));
  return {
    total: rows.length,
    sold: soldRows.length,
    not_sold: rows.filter((r) => /not sold/i.test(r.status)).length,
    lots: new Set(rows.map((r) => r.lot)).size,
    min_price: priced.length ? Math.min(...priced.map((r) => r.price)) : null,
    max_price: priced.length ? Math.max(...priced.map((r) => r.price)) : null,
    last_sold: soldRows[0] ? { date: soldRows[0].date, price: soldRows[0].price } : null,
    earlier_lots_sold: earlier.filter((r) => r.sold).length,
    items: rows.slice(0, 8).map((r) => ({ ...r, current: r.lot === String(currentLot || '') })),
  };
}

/* ---------- GET /lot?url= ---------- */
async function handleLot(request, env, cors, ctx) {
  const raw = new URL(request.url).searchParams.get('url') || '';
  let target;
  try { target = new URL(raw.trim()); } catch { return fail(400, 'bad_url', 'Некоректне посилання.', cors); }
  const host = target.hostname.toLowerCase();
  if (!LOT_HOSTS.some((h) => host === h || host.endsWith('.' + h))) return fail(400, 'bad_url', 'Підтримуються лише посилання Copart та IAAI.', cors);

  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request('https://lots.cache/lot?u=' + encodeURIComponent(target.href));
  if (cache) { const hit = await cache.match(cacheKey); if (hit) return new Response(hit.body, { status: 200, headers: { ...cors, 'content-type': 'application/json; charset=utf-8', 'x-cache': 'HIT' } }); }

  let apiUrl = target.href;
  if (host === 'copart.ca' || host.endsWith('.copart.ca')) {
    const lm = target.pathname.match(/\/lot\/(\d+)/i);
    if (!lm) return fail(400, 'bad_url', 'У посиланні немає номера лота.', cors);
    apiUrl = `https://www.copart.com/lot/${lm[1]}`;
  }
  try {
    const det = await apibara(env, '/vehicles/urltodetails', { url: apiUrl });
    const rec = det.data;
    const vehicle = normalizeVehicle(rec);
    let history = null;
    const hid = rec.vin || rec.lot_number;
    if (hid) {
      try { const h = await apibara(env, `/vehicles/${encodeURIComponent(hid)}/history`, { per_page: 20 }); history = summarizeHistory(h.data && h.data.history, vehicle.lot); }
      catch (e) { if (e.code === 'api_quota' || e.code === 'api_auth') throw e; /* історії може не бути */ }
    }
    const body = JSON.stringify({ ok: true, vehicle, history, fetched_at: new Date().toISOString() });
    if (cache) ctx.waitUntil(cache.put(cacheKey, new Response(body, { headers: { 'cache-control': 'max-age=60', 'content-type': 'application/json' } })));
    return new Response(body, { status: 200, headers: { ...cors, 'content-type': 'application/json; charset=utf-8' } });
  } catch (e) {
    const msg = { not_found: 'Лот не знайдено в базі Apibara (можливо, ще не завантажений).', api_quota: 'Ліміт запитів до Apibara вичерпано.', api_auth: 'Ключ Apibara не приймається.', no_key: 'Сервіс не налаштований.', bad_request: 'Apibara не розпізнав це посилання.' }[e.code] || 'Сервіс даних тимчасово недоступний.';
    return fail(e.code === 'not_found' ? 404 : e.code === 'api_quota' ? 429 : e.code === 'bad_request' ? 422 : 502, e.code || 'api_error', msg, cors);
  }
}

/* ---------- Курс EUR→USD для розрахунку (як на сайті: НБУ; запасний 1.04) ---------- */
let rateCache = { value: 0, at: 0 };
async function getRate(env) {
  if (Number(env.EUR_USD) > 0) return Number(env.EUR_USD);
  if (rateCache.value && Date.now() - rateCache.at < 6 * 3600e3) return rateCache.value;
  try {
    const res = await fetch(env.NBU_URL || 'https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json');
    const d = await res.json();
    const usd = d.find((x) => x.cc === 'USD'), eur = d.find((x) => x.cc === 'EUR');
    if (usd && eur && usd.rate > 0 && eur.rate > 0) rateCache = { value: eur.rate / usd.rate, at: Date.now() };
  } catch (e) { /* лишаємо попереднє/запасне значення */ }
  return rateCache.value || DEFAULT_RATE;
}

/* ---------- Закріплені пошуки ---------- */
const cleanStr = (v, max) => String(v ?? '').trim().slice(0, max);
const intOrNull = (v, lo, hi) => { if (v === '' || v === null || v === undefined) return null; const n = Math.trunc(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : NaN; };

export function validateWatch(b) {
  const w = {
    manager: cleanStr(b.manager, 40), tg_username: cleanStr(b.tg_username, 40).replace(/^@+/, '') || null, platform: cleanStr(b.platform, 10).toLowerCase(),
    make: cleanStr(b.make, 40).toUpperCase() || null, model: cleanStr(b.model, 40).toUpperCase() || null, query: cleanStr(b.query, 60) || null,
    year_from: intOrNull(b.year_from, 1980, 2035), year_to: intOrNull(b.year_to, 1980, 2035), price_max: intOrNull(b.price_max, 1, 1000000),
    note: cleanStr(b.note, 300) || null,
  };
  if (!w.manager) return { error: 'Вкажіть ім\'я менеджера.' };
  if (!['', 'copart', 'iaai'].includes(w.platform)) return { error: 'Аукціон: Copart, IAAI або будь-який.' };
  for (const k of ['year_from', 'year_to', 'price_max']) if (Number.isNaN(w[k])) return { error: `Некоректне значення: ${k}.` };
  if (w.year_from && w.year_to && w.year_from > w.year_to) return { error: 'Рік «від» більший за «до».' };
  if (w.tg_username && !/^[A-Za-z0-9_]{5,32}$/.test(w.tg_username)) return { error: 'Нік у Telegram: 5–32 символи (латиниця, цифри, _), наприклад @ivan_manager.' };
  if (!w.make && !w.model && !w.query) return { error: 'Вкажіть марку, модель або VIN/пошуковий рядок.' };
  return { watch: w };
}

const WATCH_SELECT = `SELECT w.*,
  (SELECT COUNT(*) FROM alerts a WHERE a.watch_id = w.id AND a.deleted_at IS NULL) AS alerts_total,
  (SELECT COUNT(*) FROM alerts a WHERE a.watch_id = w.id AND a.sent_at IS NULL AND a.deleted_at IS NULL) AS alerts_unsent,
  (SELECT MAX(found_at) FROM alerts a WHERE a.watch_id = w.id) AS last_alert_at,
  (SELECT 1 FROM managers m WHERE m.name = w.manager AND m.chat_id IS NOT NULL) AS tg_linked
  FROM watches w`;

/** Видаляє з чату Telegram повідомлення про лоти (не більше limit за раз — ліміт підзапитів воркера) і позначає лоти видаленими */
async function deleteAlertMessages(env, alertRows, limit = 40) {
  let tgDeleted = 0, done = 0;
  for (const a of alertRows.slice(0, limit)) {
    if (a.msg_id && a.msg_chat && (await tgDelete(env, a.msg_chat, a.msg_id))) tgDeleted++;
    await env.DB.prepare("UPDATE alerts SET deleted_at = datetime('now') WHERE id = ?").bind(a.id).run();
    done++;
  }
  return { done, tgDeleted };
}

async function handleWatches(request, env, cors, path, ctx) {
  const level = accessLevel(request, env);
  if (!level) return fail(401, 'team_code', 'Невірний або відсутній код доступу.', cors);
  const admin = level === 'admin';
  const method = request.method;
  const m = path.match(/^\/watches\/(\d+)(?:\/(alerts))?$/);
  const am = path.match(/^\/alerts\/(\d+)$/);
  const needAdmin = () => fail(403, 'admin_only', 'Це може лише адміністратор (код адміністратора).', cors);

  if (am && method === 'DELETE') {   // видалити один лот: повідомлення з чату + зі списку
    if (!admin) return needAdmin();
    const a = await env.DB.prepare('SELECT * FROM alerts WHERE id = ? AND deleted_at IS NULL').bind(Number(am[1])).first();
    if (!a) return fail(404, 'not_found', 'Лот не знайдено.', cors);
    const r = await deleteAlertMessages(env, [a]);
    return json({ ok: true, tg_deleted: r.tgDeleted === 1, had_message: !!a.msg_id }, 200, cors);
  }

  if (path === '/watches' && method === 'GET') {
    const all = new URL(request.url).searchParams.get('all') === '1';
    const { results } = await env.DB.prepare(`${WATCH_SELECT} ${all ? '' : 'WHERE w.active = 1'} ORDER BY w.active DESC, w.created_at DESC LIMIT 300`).all();
    return json({ ok: true, admin, data: results.map((r) => ({ ...r, tg_linked: !!r.tg_linked })) }, 200, cors);
  }
  if (path === '/watches' && method === 'POST') {
    let body; try { body = await request.json(); } catch { return fail(400, 'bad_json', 'Очікується JSON.', cors); }
    const v = validateWatch(body || {});
    if (v.error) return fail(422, 'validation', v.error, cors);
    const w = v.watch;
    const dup = await env.DB.prepare(`SELECT id FROM watches WHERE active = 1 AND manager = ? AND platform = ? AND IFNULL(make,'') = ? AND IFNULL(model,'') = ? AND IFNULL(query,'') = ?
      AND IFNULL(year_from,0) = ? AND IFNULL(year_to,0) = ? AND IFNULL(price_max,0) = ?`)
      .bind(w.manager, w.platform, w.make || '', w.model || '', w.query || '', w.year_from || 0, w.year_to || 0, w.price_max || 0).first();
    if (dup) return fail(409, 'duplicate', 'Такий пошук у цього менеджера вже є.', cors);
    const cnt = await env.DB.prepare('SELECT COUNT(*) AS total, SUM(manager = ?) AS mine FROM watches WHERE active = 1').bind(w.manager).first();
    if (cnt.total >= MAX_WATCHES_TOTAL || (cnt.mine || 0) >= MAX_WATCHES_PER_MANAGER) return fail(429, 'limit', `Забагато закріплених пошуків (до ${MAX_WATCHES_PER_MANAGER} на менеджера). Приберіть зайві.`, cors);
    await env.DB.prepare('INSERT OR IGNORE INTO managers (name) VALUES (?)').bind(w.manager).run();
    const r = await env.DB.prepare(`INSERT INTO watches (manager, tg_username, platform, make, model, query, year_from, year_to, price_max, note)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(w.manager, w.tg_username, w.platform, w.make, w.model, w.query, w.year_from, w.year_to, w.price_max, w.note).run();
    const row = await env.DB.prepare(`${WATCH_SELECT} WHERE w.id = ?`).bind(r.meta.last_row_id).first();
    // Перша перевірка одразу після створення (1 запит до Apibara) — далі пошук перевіряється раз на день.
    // На безкоштовному тарифі кожен запуск має 10 мс процесорного часу й 50 підзапитів, тому перевірка йде в окремому запуску (SELF)
    if (ctx) ctx.waitUntil(env.SELF ? selfCall(env, `/internal/check?id=${row.id}`).catch(() => null) : checkWatchSafe(env, row, new Date()));
    return json({ ok: true, data: { ...row, tg_linked: !!row.tg_linked } }, 201, cors);
  }
  if (m && method === 'DELETE' && !m[2]) {   // прибрати пошук (лише адміністратор); ?messages=1 — і його повідомлення з чату
    if (!admin) return needAdmin();
    const wid = Number(m[1]);
    let del = null;
    if (new URL(request.url).searchParams.get('messages') === '1') {
      const { results } = await env.DB.prepare('SELECT * FROM alerts WHERE watch_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 40').bind(wid).all();
      del = await deleteAlertMessages(env, results);
    }
    const r = await env.DB.prepare('UPDATE watches SET active = 0 WHERE id = ? AND active = 1').bind(wid).run();
    return r.meta.changes ? json({ ok: true, messages_deleted: del ? del.tgDeleted : 0 }, 200, cors) : fail(404, 'not_found', 'Пошук не знайдено.', cors);
  }
  if (m && m[2] === 'alerts' && method === 'DELETE') {   // прибрати всі лоти пошуку з чату й зі списку (до 40 за раз)
    if (!admin) return needAdmin();
    const wid = Number(m[1]);
    const { results } = await env.DB.prepare('SELECT * FROM alerts WHERE watch_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 40').bind(wid).all();
    const r = await deleteAlertMessages(env, results);
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM alerts WHERE watch_id = ? AND deleted_at IS NULL').bind(wid).first();
    return json({ ok: true, deleted: r.done, tg_deleted: r.tgDeleted, remaining: left.n }, 200, cors);
  }
  if (m && m[2] === 'alerts' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM alerts WHERE watch_id = ? AND deleted_at IS NULL ORDER BY auction_at DESC LIMIT 30').bind(Number(m[1])).all();
    return json({ ok: true, admin, data: results }, 200, cors);
  }
  return fail(404, 'not_found', 'Невідомий маршрут.', cors);
}

/* ---------- Telegram ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/** Надсилає повідомлення. Повертає { ok, message_id } (message_id потрібен, щоб згодом видалити повідомлення з чату) */
async function tgSend(env, chatId, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return { ok: false };
  const res = await fetch(`${env.TELEGRAM_API_BASE || DEFAULT_TG}/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }),
  });
  let body = null;
  try { body = await res.json(); } catch (e) { /* не JSON */ }
  return { ok: res.ok, message_id: body && body.result ? body.result.message_id : null };
}

/** Видаляє повідомлення бота з чату. Повертає true, якщо Telegram видалив */
async function tgDelete(env, chatId, messageId) {
  if (!env.TELEGRAM_BOT_TOKEN || !chatId || !messageId) return false;
  try {
    const res = await fetch(`${env.TELEGRAM_API_BASE || DEFAULT_TG}/bot${env.TELEGRAM_BOT_TOKEN}/deleteMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, message_id: messageId }),
    });
    return res.ok;
  } catch (e) { return false; }
}

async function handleManagerLink(request, env, cors) {
  if (!teamOk(request, env)) return fail(401, 'team_code', 'Невірний або відсутній код доступу команди.', cors);
  let body; try { body = await request.json(); } catch { return fail(400, 'bad_json', 'Очікується JSON.', cors); }
  const name = cleanStr(body && body.manager, 40);
  if (!name) return fail(422, 'validation', 'Вкажіть ім\'я менеджера.', cors);
  await env.DB.prepare('INSERT OR IGNORE INTO managers (name) VALUES (?)').bind(name).run();
  const row = await env.DB.prepare('SELECT * FROM managers WHERE name = ?').bind(name).first();
  let code = row.link_code;
  if (!code) { code = crypto.randomUUID().replace(/-/g, '').slice(0, 12); await env.DB.prepare('UPDATE managers SET link_code = ? WHERE name = ?').bind(code, name).run(); }
  const bot = String(env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '');
  return json({ ok: true, manager: name, linked: !!row.chat_id, link: bot ? `https://t.me/${bot}?start=${code}` : null, group_fallback: !!env.TELEGRAM_GROUP_ID, bot_configured: !!env.TELEGRAM_BOT_TOKEN }, 200, cors);
}

async function handleTgWebhook(request, env) {
  const secret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || new URL(request.url).searchParams.get('s') || '';
  if (!env.WEBHOOK_SECRET || secret !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
  let up; try { up = await request.json(); } catch { return new Response('ok'); }
  const msg = up && up.message;
  const text = msg && typeof msg.text === 'string' ? msg.text.trim() : '';
  const mm = text.match(/^\/start(?:@\w+)?\s+([A-Za-z0-9]{6,32})$/);
  if (msg && mm) {
    const row = await env.DB.prepare('SELECT name FROM managers WHERE link_code = ?').bind(mm[1]).first();
    if (row) {
      await env.DB.prepare("UPDATE managers SET chat_id = ?, linked_at = datetime('now') WHERE name = ?").bind(String(msg.chat.id), row.name).run();
      await tgSend(env, msg.chat.id, `✅ Готово, <b>${esc(row.name)}</b>. Сповіщення про ваші закріплені пошуки приходитимуть сюди.`);
    } else {
      await tgSend(env, msg.chat.id, 'Код підключення недійсний. Отримайте нове посилання на сайті Urban Auto → «Пошуки».');
    }
  } else if (msg && /^\/start/.test(text)) {
    await tgSend(env, msg.chat.id, 'Щоб підключити сповіщення, відкрийте сайт Urban Auto → «Пошуки» → «Підключити Telegram».');
  }
  return new Response('ok');
}

/* ---------- Перевірка пошуків (cron) ---------- */
export function watchSearchParams(w, now = new Date()) {
  const today = now.toISOString().slice(0, 10);   // лише лоти з призначеною датою торгів — від сьогодні й далі
  return {
    lot_sub_status: 'Open', per_page: 20, platform: w.platform || undefined, make: w.make || undefined, model: w.model || undefined, s: w.query || undefined,
    year_from: w.year_from || undefined, year_to: w.year_to || undefined, price_max: w.price_max || undefined,
    auction_date_from: today,
  };
}

function watchTitle(w) {
  const parts = [[w.make, w.model].filter(Boolean).join(' ') || w.query];
  if (w.year_from || w.year_to) parts.push(`${w.year_from || '…'}–${w.year_to || '…'}`);
  if (w.price_max) parts.push(`до $${w.price_max}`);
  if (w.platform) parts.push(w.platform.toUpperCase());
  return parts.filter(Boolean).join(' · ');
}

const fmtKyiv = (iso) => new Date(iso).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const money = (n, cur) => (n ? (cur === 'CAD' ? 'C$' : '$') + Number(n).toLocaleString('en-US').replace(/,/g, ' ') : null);

function parseCalc(raw) { if (!raw) return null; try { return typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return null; } }

/** Повідомлення про один лот: зверху ім'я й нік менеджера (його відмічають), далі лот і, якщо є Buy Now, сума «під ключ» */
export function buildLotMessage(w, a, viaGroup) {
  const nick = w.tg_username ? ` @${esc(w.tg_username)}` : '';
  const price = [a.price ? `ставка ${money(a.price, a.currency)}` : null, a.buy_now ? `Buy Now ${money(a.buy_now, a.currency)}` : null].filter(Boolean).join(' · ');
  const lines = [`🔔 <b>Нове авто для пошуку</b>`, viaGroup ? `👤 Менеджер: <b>${esc(w.manager)}</b>${nick}` : null, `🔎 ${esc(watchTitle(w))}`, w.note ? `📝 ${esc(w.note)}` : null, '',
    `🚗 <b>${esc(a.title)}</b>`, `📍 ${esc(a.location)} · ${a.platform === 'copart' ? 'Copart' : 'IAAI'}`, `📅 Торги: ${fmtKyiv(a.auction_at)} (Київ)`].filter((x) => x !== null);
  if (price) lines.push(`💵 ${price}`);
  const c = parseCalc(a.calc);
  if (c && c.ok) lines.push(`🧮 Під ключ за Buy Now${c.kind === 'ca' ? ' (Канада)' : ''}: <b>≈ ${money(c.total)}</b>`);   // лише фінальна сума, без розписування
  else if (c && c.reason) lines.push(`🧮 Під ключ за Buy Now: не пораховано (${esc(c.reason)})`);
  if (a.url) lines.push(`🔗 ${esc(a.url)}`);
  return lines.join('\n');
}

async function checkWatch(env, w, now) {
  // MAX_PAGES (за замовчуванням 1) — скільки сторінок результатів (по 20 лотів) перевіряти; кожна сторінка = 1 запит до Apibara
  const pages = Math.max(1, Math.min(5, Number(env.MAX_PAGES) || 1));
  const items = [];
  let cursor;
  for (let i = 0; i < pages; i++) {
    const res = await apibara(env, '/vehicles', { ...watchSearchParams(w, now), cursor });
    items.push(...(res.data || []));
    cursor = res.meta && res.meta.next_cursor;
    if (!cursor) break;
  }
  let found = 0, rate = 0;
  for (const v of items) {
    const n = normalizeVehicle(v);
    if (!n.auction.date || n.auction.finished || new Date(n.auction.date) <= now) continue;   // потрібна майбутня дата торгів
    found++;
    let calc = null;
    if (n.pricing.buy_now) { rate = rate || await getRate(env); calc = calcBuyNow(n, rate, now); }   // розрахунок «під ключ» за Buy Now
    await env.DB.prepare(`INSERT OR IGNORE INTO alerts (watch_id, platform, lot, auction_at, title, location, price, buy_now, currency, url, calc) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(w.id, n.platform, n.lot, n.auction.date, n.title, n.location.display, n.pricing.current_bid, n.pricing.buy_now, n.currency, n.url, calc ? JSON.stringify(calc) : null).run();
  }
  await env.DB.prepare("UPDATE watches SET last_checked_at = datetime('now'), last_found = ?, last_error = NULL WHERE id = ?").bind(found, w.id).run();

  // Один лот = одне повідомлення (з відміткою менеджера). За один запуск — не більше MAX_LOTS_PER_RUN (за замовчуванням 10), решта піде наступного разу
  const maxLots = Math.max(1, Math.min(30, Number(env.MAX_LOTS_PER_RUN) || 10));
  const { results: pending } = await env.DB.prepare('SELECT * FROM alerts WHERE watch_id = ? AND sent_at IS NULL AND deleted_at IS NULL ORDER BY auction_at LIMIT ?').bind(w.id, maxLots + 1).all();
  if (!pending.length) return { found, sent: 0 };
  const mgr = await env.DB.prepare('SELECT chat_id FROM managers WHERE name = ?').bind(w.manager).first();
  const chat = (mgr && mgr.chat_id) || env.TELEGRAM_GROUP_ID || '';
  if (!chat || !env.TELEGRAM_BOT_TOKEN) return { found, sent: 0, unsent: pending.length };
  let sent = 0;
  for (const a of pending.slice(0, maxLots)) {
    const r = await tgSend(env, chat, buildLotMessage(w, a, !(mgr && mgr.chat_id)));
    if (!r.ok) break;   // не вдалося — лот лишається непоміченим і піде при наступній перевірці
    await env.DB.prepare("UPDATE alerts SET sent_at = datetime('now'), msg_chat = ?, msg_id = ? WHERE id = ?").bind(String(chat), r.message_id, a.id).run();
    sent++;
  }
  return { found, sent, unsent: pending.length - sent };
}

/** Перевіряє один пошук; помилка не падає назовні, а записується в last_error. Повертає результат або { error } */
async function checkWatchSafe(env, w, now) {
  try { return { id: w.id, ...(await checkWatch(env, w, now)) }; }
  catch (e) {
    await env.DB.prepare("UPDATE watches SET last_checked_at = datetime('now'), last_error = ? WHERE id = ?").bind(String(e.message || e).slice(0, 200), w.id).run();
    return { id: w.id, error: e.code || 'error' };
  }
}

/* Безкоштовний тариф Workers: 10 мс CPU і 50 підзапитів на один запуск. Тому щоденна перевірка йде «ланцюжком»:
 * /internal/run?offset=N бере 3 пошуки, кожен перевіряє окремим запуском через сервісний зв'язок SELF (/internal/check?id=…),
 * після чого запускає наступну трійку. Без SELF (локальна розробка) перевірка виконується послідовно в одному запуску. */
const BATCH = 3;
async function selfCall(env, path) {
  return env.SELF.fetch(`https://self.internal${path}`, { method: 'POST', headers: { 'X-Internal-Token': String(env.ADMIN_CODE || '') } });
}

async function runBatch(env, offset) {
  const { results } = await env.DB.prepare('SELECT id FROM watches WHERE active = 1 ORDER BY id LIMIT ? OFFSET ?').bind(BATCH, offset).all();
  if (!results.length) return;
  const out = await Promise.all(results.map((r) => selfCall(env, `/internal/check?id=${r.id}`).then((x) => x.json()).catch(() => ({ error: 'self' }))));
  if (out.some((o) => o.error === 'api_quota' || o.error === 'api_auth')) return;   // немає сенсу продовжувати
  if (results.length === BATCH) await selfCall(env, `/internal/run?offset=${offset + BATCH}`);
}

async function handleInternal(request, env, ctx, url, path) {
  if (request.method !== 'POST' || !safeEq(request.headers.get('X-Internal-Token'), env.ADMIN_CODE)) return new Response('forbidden', { status: 403 });
  if (path === '/internal/check') {
    const w = await env.DB.prepare('SELECT * FROM watches WHERE id = ? AND active = 1').bind(Number(url.searchParams.get('id'))).first();
    return new Response(JSON.stringify(w ? await checkWatchSafe(env, w, new Date()) : { error: 'not_found' }), { headers: { 'content-type': 'application/json' } });
  }
  if (path === '/internal/run') {   // відповідаємо одразу, роботу виконуємо у фоні (власний запуск зі своїми лімітами)
    ctx.waitUntil(runBatch(env, Math.max(0, Number(url.searchParams.get('offset')) || 0)));
    return new Response(null, { status: 202 });
  }
  return new Response('not found', { status: 404 });
}

/** Запускає перевірку всіх пошуків: ланцюжком (SELF) або, якщо SELF немає, послідовно в одному запуску */
export async function startRun(env) {
  if (env.SELF) { await selfCall(env, '/internal/run?offset=0'); return { queued: true, data: [] }; }
  return { queued: false, data: await runWatches(env) };
}

export async function runWatches(env, now = new Date()) {
  const { results } = await env.DB.prepare('SELECT * FROM watches WHERE active = 1 ORDER BY id').all();
  const out = [];
  for (const w of results) {
    const r = await checkWatchSafe(env, w, now);
    out.push(r);
    if (r.error === 'api_quota' || r.error === 'api_auth') break;   // немає сенсу продовжувати
  }
  return out;
}

/** Година за Києвом (0–23) для моменту часу */
export function kyivHour(date) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: 'numeric', hourCycle: 'h23' }).format(date));
}
/** Cron спрацьовує о 13:00 і 14:00 UTC; перевірка виконується лише тоді, коли в Києві 16:00 (взимку це 14:00 UTC, влітку 13:00 UTC) */
export function shouldRunNow(scheduledTime, env) {
  const raw = env.CHECK_HOUR_KYIV;
  const hour = raw === undefined || raw === null || String(raw).trim() === '' || Number.isNaN(Number(raw)) ? 16 : Number(raw);   // 0 (північ) теж допустимий
  return kyivHour(new Date(scheduledTime)) === hour;
}

/* ---------- Вхідна точка ---------- */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/tg/webhook' && request.method === 'POST') return handleTgWebhook(request, env);
    if (path === '/health') return json({ ok: true, key: !!env.APIBARA_KEY, team_code: !!env.TEAM_CODE, admin_code: !!env.ADMIN_CODE, self: !!env.SELF, telegram: !!env.TELEGRAM_BOT_TOKEN, db: !!env.DB,
      // tg_dm — чи можна підключати особисті чати менеджерів (потрібен вебхук бота); tg_chat — чи задано спільний чат для сповіщень
      tg_dm: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_BOT_USERNAME && env.WEBHOOK_SECRET), tg_chat: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_GROUP_ID) }, 200, cors);

    if (path === '/lot' && request.method === 'GET') {
      if (!originAllowed(request, env)) return fail(403, 'forbidden', 'Доступ лише з сайту Urban Auto.', cors);
      return handleLot(request, env, cors, ctx);
    }
    if (path === '/managers/link' && request.method === 'POST') return handleManagerLink(request, env, cors);
    if (path === '/watches' || path.startsWith('/watches/') || path.startsWith('/alerts/')) return handleWatches(request, env, cors, path, ctx);
    if (path === '/run' && request.method === 'POST') {   // ручний запуск перевірки (лише адміністратор)
      if (!adminOk(request, env)) return fail(401, 'admin_only', 'Потрібен код адміністратора.', cors);
      const r = await startRun(env);
      return json({ ok: true, queued: r.queued, data: r.data }, 200, cors);
    }
    if (path.startsWith('/internal/')) return handleInternal(request, env, ctx, url, path);
    return fail(404, 'not_found', 'Невідомий маршрут.', cors);
  },

  async scheduled(event, env, ctx) {
    if (!shouldRunNow(event.scheduledTime, env)) return;   // «зайвий» запуск cron (інша година за Києвом) — нічого не робимо
    ctx.waitUntil(startRun(env));
  },
};
