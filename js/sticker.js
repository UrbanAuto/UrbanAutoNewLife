/* Free Window Sticker: безкоштовний window sticker (PDF) за VIN через api.vin-check.com.ua.
 *
 * API (з файлу free_sticker_api_v1.0.txt): GET api_free_window_stickers.php?api_key=…&vin=…
 * повертає PDF або JSON {"success":false,"errors":{"<код>":"<текст>"}}.
 * Коди: 1 немає ключа, 2 невірний ключ, 3 помилка доступу, 4 довжина VIN, 5 VIN немає в базі стікерів, 6 марка не підтримується.
 *
 * Два режими (js/sticker-config.js):
 *  • endpoint (рекомендовано) — власний проксі (див. worker/), ключ API лежить на сервері, браузер бачить помилки
 *    й може показати PDF на сторінці;
 *  • apiKey — прямий запит. API не віддає CORS-заголовків, тому PDF відкривається/завантажується в новій вкладці,
 *    а ключ видно в коді сторінки. Для публічного сайту так робити не варто.
 */
(function () {
  const API_URL = 'https://api.vin-check.com.ua/api_free_window_stickers.php';
  const BRANDS = ['CHRYSLER', 'DODGE', 'JEEP', 'FIAT', 'ALFA ROMEO', 'CHEVROLET', 'SUBARU', 'CADILLAC', 'GMC', 'BUICK'];
  const ERRORS = {
    1: 'Не вказано ключ API.',
    2: 'Невірний ключ API.',
    3: 'Помилка доступу до сервісу.',
    4: 'Неправильна довжина VIN: потрібно 17 символів.',
    5: 'Цього VIN немає в базі стікерів.',
    6: 'Марка не підтримується сервісом.',
  };
  const RECENT_KEY = 'ws-recent';
  const el = (id) => document.getElementById(id);
  const vinEl = el('wsVin'), brandEl = el('wsBrand'), btn = el('wsBtn'), statusEl = el('wsStatus');
  if (!vinEl) return;

  /* ---------- Конфіг ---------- */
  const cfg = () => Object.assign({ endpoint: '', apiKey: '' }, window.STICKER_CONFIG || {});
  // Локальний файл з ключем (не потрапляє в git) вантажимо лише на локальній машині — на сайті його немає
  if (/^(localhost|127\.0\.0\.1|\[::1\]|)$/.test(location.hostname)) {
    const s = document.createElement('script');
    s.src = 'js/sticker-config.local.js';
    s.onerror = () => {};
    document.head.appendChild(s);
  }

  /* ---------- VIN ---------- */
  const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;
  const TR = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
  const W = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
  const cleanVin = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 17);
  function checkDigitOk(vin) {   // контрольна цифра (9-й символ) — обов'язкова лише для авто з Північної Америки
    let sum = 0;
    for (let i = 0; i < 17; i++) {
      const c = vin[i];
      const v = /\d/.test(c) ? Number(c) : TR[c];
      sum += v * W[i];
    }
    const r = sum % 11;
    return vin[8] === (r === 10 ? 'X' : String(r));
  }
  const vinProblem = (vin) => {
    if (/[IOQ]/.test(vin)) return 'У VIN не буває літер I, O, Q — перевірте код.';
    if (vin.length === 17 && !VIN_RE.test(vin)) return 'VIN містить недопустимі символи.';
    return '';
  };

  /* ---------- Стан ---------- */
  function setStatus(kind, html) {
    statusEl.className = 'ws-status' + (kind ? ' ' + kind : '');
    statusEl.innerHTML = html || '';
  }
  function refresh() {
    const vin = cleanVin(vinEl.value);
    if (vinEl.value !== vin) vinEl.value = vin;   // великі літери, без пробілів і зайвих символів
    el('wsCount').textContent = `${vin.length} / 17`;
    el('wsCount').className = vin.length === 17 ? 'ok' : '';
    const bad = vinProblem(vin);
    let hint = bad;
    if (!bad && vin.length === 17 && '12345'.includes(vin[0]) && !checkDigitOk(vin)) {
      hint = 'Контрольна цифра VIN не збігається — можлива помилка в коді. Запит усе одно можна надіслати.';
    }
    const h = el('wsVinHint');
    h.textContent = hint; h.hidden = !hint; h.className = 'note ws-hint' + (bad ? ' err' : '');
    btn.disabled = !(VIN_RE.test(vin) && brandEl.value);
  }

  /* ---------- Останні запити ---------- */
  const loadRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (e) { return []; } };
  function saveRecent(vin, brand) {
    const list = [{ vin, brand }, ...loadRecent().filter((x) => x.vin !== vin)].slice(0, 6);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch (e) { /* ігноруємо */ }
    renderRecent();
  }
  function renderRecent() {
    const box = el('wsRecent'), list = loadRecent();
    box.innerHTML = list.length
      ? list.map((x, i) => `<button type="button" class="recent" data-i="${i}"><b>${x.vin}</b><span>${x.brand}</span></button>`).join('')
      : '<p class="note">Тут з\'являтимуться ваші останні VIN.</p>';
    el('wsRecentClear').hidden = !list.length;
  }

  /* ---------- Запит ---------- */
  const errText = (json) => {
    const e = json && json.errors ? Object.entries(json.errors)[0] : null;
    return e ? (ERRORS[e[0]] || e[1]) : 'Невідома помилка сервісу.';
  };
  let blobUrl = '';
  function showPreview(blob, name) {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = URL.createObjectURL(blob);
    el('wsFrame').src = blobUrl;
    const a = el('wsDownload'); a.href = blobUrl; a.download = name;
    el('wsPreview').hidden = false;
    return a;
  }

  async function viaProxy(endpoint, vin, brand) {
    const res = await fetch(`${endpoint}${endpoint.includes('?') ? '&' : '?'}vin=${encodeURIComponent(vin)}`);
    const type = res.headers.get('content-type') || '';
    if (type.includes('pdf')) {
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const name = (cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i) || [])[1] || `window_sticker_${vin}.pdf`;
      showPreview(blob, name).click();
      const make = name.split('_')[0].toUpperCase();
      const note = make && !brand.replace(' ', '_').startsWith(make) && make !== brand
        ? ` У файлі марка <b>${make}</b>, а ви обрали <b>${brand}</b> — перевірте VIN.` : '';
      setStatus(note ? 'warn' : 'ok', `Готово: <b>${name}</b> завантажено.${note}`);
    } else {
      let json = null;
      try { json = await res.json(); } catch (e) { /* не JSON */ }
      setStatus('err', errText(json));
    }
  }

  function direct(key, vin) {
    const a = document.createElement('a');
    a.href = `${API_URL}?api_key=${encodeURIComponent(key)}&vin=${encodeURIComponent(vin)}`;
    a.target = '_blank'; a.rel = 'noopener noreferrer';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setStatus('ok', 'Запит надіслано — PDF завантажується в новій вкладці. Якщо там з\'явилось повідомлення, а не файл, VIN відсутній у базі стікерів або марка не підтримується.');
  }

  async function submit() {
    const vin = cleanVin(vinEl.value), brand = brandEl.value, c = cfg();
    if (!VIN_RE.test(vin) || !brand) return;
    if (!c.endpoint && !c.apiKey) {
      setStatus('warn', 'Ключ API не налаштований. Додайте його в <code>js/sticker-config.local.js</code> (локально) або вкажіть адресу проксі в <code>js/sticker-config.js</code>.');
      return;
    }
    btn.disabled = true; btn.textContent = 'Завантаження…';
    el('wsPreview').hidden = true;
    setStatus('', 'Запит до сервісу…');
    try {
      if (c.endpoint) await viaProxy(c.endpoint, vin, brand); else direct(c.apiKey, vin);
      saveRecent(vin, brand);
    } catch (e) {
      setStatus('err', 'Не вдалося зв\'язатися з сервісом. Перевірте інтернет і спробуйте ще раз.');
    } finally {
      btn.textContent = 'Отримати Window Sticker'; refresh();
    }
  }

  /* ---------- Ініціалізація ---------- */
  brandEl.innerHTML = '<option value="">Оберіть марку…</option>' + BRANDS.map((b) => `<option>${b}</option>`).join('');
  el('wsBrands').innerHTML = BRANDS.map((b) => `<button type="button" class="chipbtn" data-b="${b}">${b}</button>`).join('');
  el('wsBrands').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-b]'); if (!b) return;
    brandEl.value = b.dataset.b; refresh(); brandEl.focus();
  });
  el('wsRecent').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-i]'); if (!b) return;
    const x = loadRecent()[Number(b.dataset.i)]; if (!x) return;
    vinEl.value = x.vin; brandEl.value = x.brand; refresh(); setStatus('', '');
  });
  el('wsRecentClear').addEventListener('click', () => {
    try { localStorage.removeItem(RECENT_KEY); } catch (e) { /* ігноруємо */ }
    renderRecent();
  });
  vinEl.addEventListener('input', () => { setStatus('', ''); refresh(); });
  vinEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !btn.disabled) submit(); });
  brandEl.addEventListener('change', refresh);
  btn.addEventListener('click', submit);
  refresh(); renderRecent();
})();
