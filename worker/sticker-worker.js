/* Cloudflare Worker: проксі для Free Window Sticker.
 * Ключ API лежить у секреті STICKER_API_KEY і ніколи не потрапляє в браузер.
 * Приймає GET ?vin=XXXXXXXXXXXXXXXXX і повертає PDF або JSON з помилкою, з CORS для дозволених сайтів.
 *
 * Розгортання (один раз):
 *   cd worker && npx wrangler login
 *   npx wrangler secret put STICKER_API_KEY      # вставте ключ API
 *   npx wrangler deploy
 * Потім адресу воркера впишіть у js/sticker-config.js → endpoint.
 */
const API_URL = 'https://api.vin-check.com.ua/api_free_window_stickers.php';
const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;

// Дозволені сайти (ALLOWED_ORIGINS) і localhost для локальної роботи
function originAllowed(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const ok = originAllowed(request, env);
  return {
    'Access-Control-Allow-Origin': ok ? origin : 'null',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Expose-Headers': 'Content-Disposition, Content-Type',
    'Vary': 'Origin',
  };
}

const json = (body, status, cors) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json; charset=utf-8' } });

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    // Запити не з нашого сайту (без Origin або з чужим) не обробляємо — щоб ніхто не витрачав ключ API
    if (!originAllowed(request, env)) return json({ success: false, errors: { 3: 'помилка доступу' } }, 403, cors);
    if (request.method !== 'GET') return json({ success: false, errors: { 3: 'помилка доступу' } }, 405, cors);

    const vin = (new URL(request.url).searchParams.get('vin') || '').trim().toUpperCase();
    if (!VIN_RE.test(vin)) return json({ success: false, errors: { 4: 'помилкове значення довжини VIN' } }, 400, cors);
    if (!env.STICKER_API_KEY) return json({ success: false, errors: { 1: 'вкажіть ключ API' } }, 500, cors);

    const upstream = await fetch(`${API_URL}?api_key=${encodeURIComponent(env.STICKER_API_KEY)}&vin=${vin}`);
    const headers = { ...cors, 'content-type': upstream.headers.get('content-type') || 'application/octet-stream' };
    const cd = upstream.headers.get('content-disposition');
    if (cd) headers['content-disposition'] = cd;
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
