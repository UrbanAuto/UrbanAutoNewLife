/* Закріплені пошуки: менеджер записує, яке авто шукає. Сервіс (Cloudflare Worker + D1) щогодини перевіряє Copart та IAAI
 * через Apibara.tech і, коли знайдено авто з датою торгів, надсилає менеджеру сповіщення в Telegram.
 * Тут же видно, хто з менеджерів що шукає. Доступ — за кодом команди (зберігається в цьому браузері).
 */
(function () {
  const $id = (id) => document.getElementById(id);
  if (!$id('pinView')) return;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = () => String((window.LOTS_CONFIG && window.LOTS_CONFIG.endpoint) || '').replace(/\/+$/, '');
  const KEY_CODE = 'pins-team-code', KEY_MGR = 'pins-manager', KEY_NICK = 'pins-nick';
  const store = {
    get: (k) => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ігноруємо */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch (e) { /* ігноруємо */ } },
  };
  const MAKES = ['TOYOTA', 'HONDA', 'BMW', 'MERCEDES-BENZ', 'AUDI', 'VOLKSWAGEN', 'FORD', 'CHEVROLET', 'DODGE', 'JEEP', 'CHRYSLER', 'LEXUS', 'MAZDA', 'NISSAN', 'HYUNDAI', 'KIA',
    'SUBARU', 'TESLA', 'PORSCHE', 'LAND ROVER', 'VOLVO', 'CADILLAC', 'GMC', 'BUICK', 'INFINITI', 'ACURA', 'MITSUBISHI', 'FIAT', 'ALFA ROMEO', 'MINI', 'JAGUAR', 'RAM'];
  $id('pinMakes').innerHTML = MAKES.map((m) => `<option value="${m}"></option>`).join('');

  const state = { watches: [], filter: '', open: new Set(), alerts: {}, timer: 0, loading: false, admin: false };

  /* ---------- Запити ---------- */
  async function api(path, opts = {}) {
    let res;
    try {
      res = await fetch(base() + path, { ...opts, headers: { 'Content-Type': 'application/json', 'X-Team-Code': store.get(KEY_CODE), ...(opts.headers || {}) } });
    } catch (e) { const err = new Error('Не вдалося зв\'язатися із сервісом пошуків.'); err.code = 'network'; throw err; }
    let body = null;
    try { body = await res.json(); } catch (e) { /* не JSON */ }
    if (!res.ok || !body || body.ok === false) {
      const err = new Error((body && body.message) || 'Сервіс пошуків тимчасово недоступний.');
      err.code = (body && body.error) || 'error'; err.status = res.status;
      throw err;
    }
    return body;
  }

  /* ---------- Екрани ---------- */
  function show(which) {   // 'gate' | 'main'
    $id('pinGate').hidden = which !== 'gate';
    $id('pinFormCard').hidden = which !== 'main';
    $id('pinListCard').hidden = which !== 'main';
  }
  function gate(note, status) {
    show('gate');
    $id('pinGateNote').textContent = note;
    $id('pinGateStatus').className = 'ws-status' + (status ? ' err' : '');
    $id('pinGateStatus').textContent = status || '';
    const off = !base();
    $id('pinCode').disabled = off; $id('pinLogin').disabled = off;
  }

  async function enter() {
    stopTimer();
    if (!base()) { gate('Сервіс закріплених пошуків ще не підключено: адреса не вказана в js/lots-config.js.'); return; }
    if (!store.get(KEY_CODE)) { gate('Введіть код доступу, щоб бачити й додавати пошуки.'); return; }
    $id('pinManager').value = $id('pinManager').value || store.get(KEY_MGR);
    $id('pinNick').value = $id('pinNick').value || store.get(KEY_NICK);
    show('main');
    configureTg();
    await load();
    state.timer = setInterval(() => { if (!$id('pinView').hidden) load(true); }, 60000);
  }
  function stopTimer() { clearInterval(state.timer); state.timer = 0; }

  function resetSession() { state.watches = []; state.open.clear(); state.alerts = {}; state.admin = false; state.filter = ''; }

  async function login() {
    const code = $id('pinCode').value.trim();
    if (!code) return;
    resetSession();   // новий вхід (можливо, з іншим кодом) — не переносимо стан і права попереднього
    store.set(KEY_CODE, code);
    $id('pinGateStatus').className = 'ws-status'; $id('pinGateStatus').textContent = 'Перевіряю…';
    try { await api('/watches'); $id('pinCode').value = ''; await enter(); }
    catch (e) {
      if (e.code === 'team_code') { store.del(KEY_CODE); gate('Введіть код доступу.', 'Невірний код доступу.'); }
      else gate('Введіть код доступу.', e.message);
    }
  }

  /* ---------- Список ---------- */
  const fmtStamp = (s) => { if (!s) return '—'; const d = new Date(String(s).replace(' ', 'T') + 'Z'); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };
  const money = (n, cur) => (cur === 'CAD' ? 'C$' : '$') + Math.round(n).toLocaleString('uk-UA').replace(/\u00a0/g, ' ');

  function criteria(w) {
    const bits = [];
    if (w.year_from || w.year_to) bits.push(`${w.year_from || '…'}–${w.year_to || '…'}`);
    if (w.price_max) bits.push(`ставка до ${money(w.price_max)}`);
    if (w.query) bits.push(`пошук «${esc(w.query)}»`);
    return bits.join(' · ');
  }

  function renderFilter() {
    const counts = {};
    state.watches.forEach((w) => { counts[w.manager] = (counts[w.manager] || 0) + 1; });
    const names = Object.keys(counts).sort((a, b) => a.localeCompare(b, 'uk-UA'));
    if (state.filter && !counts[state.filter]) state.filter = '';
    $id('pinFilter').innerHTML = `<button type="button" class="chipbtn ${state.filter ? '' : 'on'}" data-m="">Усі (${state.watches.length})</button>` +
      names.map((n) => `<button type="button" class="chipbtn ${state.filter === n ? 'on' : ''}" data-m="${esc(n)}">${esc(n)} (${counts[n]})</button>`).join('');
  }

  function alertsHtml(id) {
    const list = state.alerts[id];
    if (!list) return '<p class="note">Завантаження…</p>';
    if (!list.length) return '<p class="note">Поки нічого не знайдено. Наступна перевірка — завтра о 16:00 (Київ).</p>';
    const row = (a) => `<li data-alert="${a.id}"><a href="${esc(a.url || '#')}" target="_blank" rel="noopener noreferrer">${esc(a.title)}</a>` +
      `<span>${esc(a.location || '')} · ${a.platform === 'copart' ? 'Copart' : 'IAAI'}</span>` +
      `<span>📅 ${new Date(a.auction_at).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` +
      `${a.price ? ` · ставка ${money(a.price, a.currency)}` : ''}${a.buy_now ? ` · Buy Now ${money(a.buy_now, a.currency)}` : ''}</span>` +
      `<span class="lot-state">${a.sent_at ? `✓ надіслано в чат ${fmtStamp(a.sent_at)}${a.msg_id ? '' : ' (id повідомлення не збережено)'}` : '<em>в черзі на відправку</em>'}` +
      `${state.admin ? ` <button type="button" class="linkbtn danger" data-del-alert="${a.id}">Видалити</button>` : ''}</span></li>`;
    return '<ul class="pin-lots">' + list.map(row).join('') + '</ul>' +
      (state.admin ? `<div class="pin-bulk"><button type="button" class="linkbtn danger" data-del-all="${id}">Видалити всі повідомлення цього пошуку</button></div>` : '');
  }

  function renderList() {
    renderFilter();
    const rows = state.watches.filter((w) => !state.filter || w.manager === state.filter);
    if (!rows.length) { $id('pinList').innerHTML = '<p class="note">Закріплених пошуків ще немає. Додайте перший зліва.</p>'; return; }
    $id('pinList').innerHTML = rows.map((w) => {
      const title = [w.make, w.model].filter(Boolean).join(' ') || w.query || 'Пошук';
      const open = state.open.has(w.id);
      const status = w.last_error ? `<span class="pin-err">Помилка перевірки: ${esc(w.last_error)}</span>`
        : w.last_checked_at ? `Знайдено зараз: <b>${w.last_found ?? 0}</b> · надіслано: ${w.alerts_total - w.alerts_unsent}${w.alerts_unsent ? ` · <span class="pin-err">не надіслано: ${w.alerts_unsent}</span>` : ''} · перевірено ${fmtStamp(w.last_checked_at)}`
        : 'Перша перевірка триває — оновіть список через кілька секунд.';
      return `<article class="pin" data-id="${w.id}">
        <div class="pin-top"><b>${esc(title)}</b><span class="pin-badge">${w.platform ? (w.platform === 'copart' ? 'Copart' : 'IAAI') : 'Copart · IAAI'}</span></div>
        ${criteria(w) ? `<div class="pin-crit">${criteria(w)}</div>` : ''}
        <div class="pin-who">👤 <b>${esc(w.manager)}</b>${w.tg_username ? ` <span class="nick">@${esc(w.tg_username)}</span>` : ''} <span class="tgflag ${w.tg_linked ? 'ok' : 'warn'}">${w.tg_linked ? 'Telegram ✓' : 'без Telegram'}</span> · додано ${fmtStamp(w.created_at)}</div>
        ${w.note ? `<div class="pin-note">📝 ${esc(w.note)}</div>` : ''}
        <div class="pin-stat">${status}</div>
        <div class="pin-actions"><button type="button" class="linkbtn" data-act="alerts">${open ? 'Сховати знайдені' : 'Показати знайдені'}</button>${state.admin ? '<button type="button" class="linkbtn danger" data-act="del">Прибрати пошук</button>' : ''}</div>
        ${open ? `<div class="pin-alerts">${alertsHtml(w.id)}</div>` : ''}
      </article>`;
    }).join('');
  }

  async function load(silent) {
    if (state.loading) return;
    state.loading = true;
    try {
      const res = await api('/watches');
      state.watches = res.data || [];
      state.admin = !!res.admin;
      $id('pinListCard').classList.toggle('is-admin', state.admin);
      renderList();
      await Promise.all([...state.open].map(async (id) => { try { state.alerts[id] = (await api(`/watches/${id}/alerts`)).data; } catch (e) { /* ігноруємо */ } }));
      if (state.open.size) renderList();
    } catch (e) {
      if (e.code === 'team_code') { store.del(KEY_CODE); stopTimer(); resetSession(); gate('Введіть код доступу.', 'Код доступу змінено або недійсний.'); }
      else if (!silent) $id('pinList').innerHTML = `<p class="ws-status err">${esc(e.message)}</p>`;
    } finally { state.loading = false; }
  }

  /* ---------- Додавання пошуку ---------- */
  function setStatus(kind, text) { const s = $id('pinStatus'); s.className = 'ws-status' + (kind ? ' ' + kind : ''); s.textContent = text || ''; }

  async function add() {
    const val = (id) => $id(id).value.trim();
    const manager = val('pinManager');
    if (!manager) { setStatus('err', 'Вкажіть ім\'я менеджера.'); $id('pinManager').focus(); return; }
    const nick = val('pinNick').replace(/^@+/, '');
    if (!/^[A-Za-z0-9_]{5,32}$/.test(nick)) { setStatus('err', 'Вкажіть ваш нік у Telegram (5–32 символи: латиниця, цифри, _), наприклад @ivan_manager — за ним вас відмітять у сповіщенні.'); $id('pinNick').focus(); return; }
    if (!val('pinMake') && !val('pinModel') && !val('pinQuery')) { setStatus('err', 'Вкажіть марку, модель або VIN.'); $id('pinMake').focus(); return; }
    const body = {
      manager, tg_username: nick, platform: val('pinPlatform'), make: val('pinMake'), model: val('pinModel'), query: val('pinQuery'), note: val('pinNote'),
      year_from: val('pinYearFrom'), year_to: val('pinYearTo'), price_max: val('pinPrice'),
    };
    $id('pinAdd').disabled = true; setStatus('', 'Зберігаю…');
    try {
      await api('/watches', { method: 'POST', body: JSON.stringify(body) });
      store.set(KEY_MGR, manager); store.set(KEY_NICK, nick);
      ['pinMake', 'pinModel', 'pinYearFrom', 'pinYearTo', 'pinPrice', 'pinQuery', 'pinNote'].forEach((id) => { $id(id).value = ''; });
      setStatus('ok', 'Закріплено ✓ Перша перевірка вже йде; далі сповіщення про авто з датою торгів — щодня о 16:00 за Києвом.');
      state.filter = '';
      await load();
      setTimeout(() => { if (!$id('pinView').hidden) load(true); }, 5000);   // підтягнути результат першої перевірки
    } catch (e) {
      if (e.code === 'team_code') { store.del(KEY_CODE); gate('Введіть код доступу.', 'Код доступу недійсний.'); }
      else setStatus('err', e.message);
    } finally { $id('pinAdd').disabled = false; }
  }

  /* ---------- Telegram ---------- */
  // Без вебхука бота особисті повідомлення неможливі: тоді сповіщення йдуть у спільний чат Urban Auto з ім'ям менеджера
  async function configureTg() {
    let h = null;
    try { h = await (await fetch(base() + '/health')).json(); } catch (e) { /* ігноруємо */ }
    const dm = !!(h && h.tg_dm), chat = !!(h && h.tg_chat);
    $id('pinTgBtn').hidden = !dm;
    $id('pinTgNote').textContent = dm ? 'Вкажіть ім\'я й підключіть Telegram, щоб повідомлення приходили вам особисто.'
      : chat ? 'Сповіщення приходять у групу Urban Auto Київ у Telegram: вас відмітять за ніком, а якщо в лоті є Buy Now, одразу буде сума «під ключ».'
      : h ? 'Telegram-сповіщення ще не налаштовані адміністратором: знайдені авто видно в списку нижче.' : '';
  }

  async function tgConnect(openWindow) {
    const manager = $id('pinManager').value.trim();
    const note = $id('pinTgNote');
    if (!manager) { note.textContent = 'Спершу вкажіть ім\'я менеджера.'; $id('pinManager').focus(); return; }
    store.set(KEY_MGR, manager);
    try {
      const r = await api('/managers/link', { method: 'POST', body: JSON.stringify({ manager }) });
      if (r.linked) note.textContent = `✓ Telegram підключено для «${manager}». Сповіщення приходитимуть особисто.`;
      else if (r.link) {
        note.textContent = 'Відкрийте бота, натисніть Start, потім поверніться й натисніть «Перевірити підключення».';
        $id('pinTgBtn').textContent = 'Перевірити підключення';
        if (openWindow) window.open(r.link, '_blank', 'noopener');
      } else note.textContent = r.group_fallback ? 'Особисте підключення не налаштоване — сповіщення йтимуть у спільну групу.' : 'Telegram-бот ще не налаштований адміністратором.';
    } catch (e) { note.textContent = e.message; }
  }

  /* ---------- Події ---------- */
  document.addEventListener('modechange', (ev) => { if (ev.detail === 'pins') enter(); else stopTimer(); });
  $id('pinLogin').addEventListener('click', login);
  $id('pinCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
  $id('pinAdd').addEventListener('click', add);
  $id('pinRefresh').addEventListener('click', () => load());
  $id('pinLogout').addEventListener('click', () => { store.del(KEY_CODE); resetSession(); $id('pinListCard').classList.remove('is-admin'); enter(); });
  $id('pinFilter').addEventListener('click', (ev) => { const b = ev.target.closest('[data-m]'); if (b) { state.filter = b.dataset.m; renderList(); } });
  $id('pinTgBtn').addEventListener('click', () => tgConnect(true));
  $id('pinManager').addEventListener('change', () => { store.set(KEY_MGR, $id('pinManager').value.trim()); $id('pinTgBtn').textContent = 'Підключити Telegram'; });
  $id('pinList').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-act]'); if (!b) return;
    const id = Number(b.closest('.pin').dataset.id);
    if (b.dataset.act === 'alerts') {
      if (state.open.has(id)) state.open.delete(id); else { state.open.add(id); try { state.alerts[id] = (await api(`/watches/${id}/alerts`)).data; } catch (e) { state.alerts[id] = []; } }
      renderList();
    } else if (b.dataset.act === 'del') {
      const w = state.watches.find((x) => x.id === id);
      const name = [w && w.make, w && w.model].filter(Boolean).join(' ') || 'без назви';
      if (!window.confirm(`Прибрати пошук «${name}» менеджера ${w ? w.manager : ''}?`)) return;
      const sent = w ? w.alerts_total - w.alerts_unsent : 0;
      const withMsgs = sent > 0 && window.confirm(`Видалити також повідомлення про його лоти з групи Telegram (${sent} шт.)?\nOK — видалити, Скасувати — залишити в групі.`);
      try { await api(`/watches/${id}${withMsgs ? '?messages=1' : ''}`, { method: 'DELETE' }); state.open.delete(id); await load(); } catch (e) { setStatus('err', e.message); }
    }
  });

  // Адміністратор: видалити один лот або всі лоти пошуку (повідомлення з групи + зі списку)
  $id('pinList').addEventListener('click', async (ev) => {
    const one = ev.target.closest('[data-del-alert]'), all = ev.target.closest('[data-del-all]');
    if (!one && !all) return;
    const card = ev.target.closest('.pin'); const wid = Number(card.dataset.id);
    try {
      if (one) {
        if (!window.confirm('Видалити це повідомлення з групи Telegram та зі списку?')) return;
        const r = await api(`/alerts/${one.dataset.delAlert}`, { method: 'DELETE' });
        if (r.had_message && !r.tg_deleted) window.alert('Зі списку прибрано, але Telegram не дозволив видалити повідомлення в групі (наприклад, воно старше 48 годин). Видаліть його вручну.');
      } else {
        if (!window.confirm('Видалити з групи Telegram і зі списку всі повідомлення цього пошуку?')) return;
        let r; do { r = await api(`/watches/${wid}/alerts`, { method: 'DELETE' }); } while (r.remaining > 0 && r.deleted > 0);
      }
      state.alerts[wid] = (await api(`/watches/${wid}/alerts`)).data; await load();
    } catch (e) { setStatus('err', e.message); }
  });

  // Сторінку відкрито одразу на вкладці «Пошуки»: чекаємо завершення завантаження (адреса сервісу може підвантажуватись із локального файлу)
  if (!$id('pinView').hidden) { if (document.readyState === 'complete') enter(); else window.addEventListener('load', () => { if (!$id('pinView').hidden) enter(); }); }
})();
