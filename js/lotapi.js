/* Клієнт сервісу лотів (Cloudflare Worker «urban-auto-lots» → Apibara.tech).
 * За посиланням Copart/IAAI повертає дані авто, поточну ставку, Buy Now й історію торгів.
 * Налаштування: js/lots-config.js → window.LOTS_CONFIG.endpoint (адреса воркера).
 * Для локальної роботи адресу можна покласти в js/lots-config.local.js (в .gitignore).
 */
(function () {
  const cfg = () => Object.assign({ endpoint: '' }, window.LOTS_CONFIG || {});
  if (/^(localhost|127\.0\.0\.1|\[::1\]|)$/.test(location.hostname)) {
    const s = document.createElement('script');
    s.src = 'js/lots-config.local.js'; s.onerror = () => {};
    document.head.appendChild(s);
  }
  const enabled = () => !!cfg().endpoint;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Суми лотів Канади Apibara віддає в канадських доларах (cur === 'CAD') — показуємо їх як C$
  const money = (n, cur) => (n || n === 0 ? (cur === 'CAD' ? 'C$' : '$') + Math.round(n).toLocaleString('uk-UA').replace(/\u00a0/g, ' ') : '—');
  const plural = (n, f) => { const a = n % 100, b = n % 10; return a > 10 && a < 20 ? f[2] : b === 1 ? f[0] : b >= 2 && b <= 4 ? f[1] : f[2]; };
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');
  const fmtDateTime = (iso) => new Date(iso).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const FUEL_NAME = { petrol: 'Бензин', hybrid: 'Гібрид', electric: 'Електро', diesel: 'Дизель' };

  async function fetchLot(url) {
    let res;
    try { res = await fetch(`${cfg().endpoint}/lot?url=${encodeURIComponent(url)}`); }
    catch (e) { const err = new Error('Не вдалося зв\'язатися із сервісом лотів.'); err.code = 'network'; throw err; }
    let body = null;
    try { body = await res.json(); } catch (e) { /* не JSON */ }
    if (!res.ok || !body || !body.ok) {
      const err = new Error((body && body.message) || 'Сервіс лотів тимчасово недоступний.');
      err.code = (body && body.error) || 'api_error'; err.status = res.status;
      throw err;
    }
    return body;
  }

  /* Майданчик відправлення з даних лота → ключ у наших таблицях логістики (null — не знайдено) */
  const nk = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  function mapSite(v, logistics) {
    const keys = Object.keys(logistics || {});
    if (!keys.length || !v || !v.location) return { site: null, approx: false };
    const { city, state, office } = v.location;
    if (v.platform === 'copart') {   // slug «ca-los-angeles» → таблиця псевдонімів, зібрана раніше
      const slug = `${String(state || '').toLowerCase()}-${String(city || '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.replace(/-+$/, '');
      const al = (window.COPART_ALIASES || {})[slug];
      if (al && keys.includes(al)) return { site: al, approx: false };
    }
    const cands = [city, office].filter(Boolean);
    for (const c of cands) {
      const hit = keys.find((k) => nk(k) === nk(c) || nk(k.replace(/[\s,]+[A-Z]{2}$/, '')) === nk(c));
      if (hit) return { site: hit, approx: false };
    }
    for (const c of cands) {   // «Orlando-North» → «Orlando»: найближчий майданчик того ж міста
      const base = nk(String(c).split(/[-/(]/)[0]);
      const hit = base && keys.find((k) => nk(k) === base);
      if (hit) return { site: hit, approx: true };
    }
    return { site: null, approx: false };
  }

  /* Яку ціну підставити: поточна ставка → інакше Buy Now → інакше фінальна ціна завершеного лота */
  function pickPrice(v) {
    const p = v.pricing, a = v.auction;
    if (a.finished && p.sold_price) return { kind: 'sold', value: p.sold_price };
    if (p.current_bid) return { kind: 'bid', value: p.current_bid };
    if (p.buy_now) return { kind: 'buy_now', value: p.buy_now };
    return { kind: null, value: null };
  }

  function renderHistory(h, cur) {
    if (!h || !h.total) return '<div class="lc-hist"><b>Історія торгів</b><p>Записів немає: за даними Apibara раніше не продавався.</p></div>';
    const soldPrices = h.items.filter((i) => i.sold && i.price).map((i) => money(i.price, cur));
    const head = h.sold
      ? `Продавався <b>${h.sold} ${plural(h.sold, ['раз', 'рази', 'разів'])}</b>${soldPrices.length ? ': ' + soldPrices.join(', ') : ''}`
      : 'Ще <b>не продавався</b>';
    const rows = h.items.slice(0, 5).map((i) =>
      `<li class="${i.sold ? 'sold' : 'nosold'}"><span>${fmtDate(i.date)}</span><span>${esc(i.status)}</span><b>${i.price ? money(i.price, cur) : '—'}</b>${i.current ? '<em>цей лот</em>' : ''}</li>`).join('');
    return `<div class="lc-hist"><b>Історія торгів</b>
      <p>${head}. Торгів: ${h.total}${h.not_sold ? `, без продажу: ${h.not_sold}` : ''}${h.min_price && h.max_price && h.min_price !== h.max_price ? `. Діапазон цін: ${money(h.min_price, cur)} – ${money(h.max_price, cur)}` : ''}.</p>
      <ul>${rows}</ul></div>`;
  }

  /* Картка лота: фото, назва, дата торгів, ціни, кнопки вибору ціни, що підставлено, історія */
  function renderCard(d, ctx) {
    const v = d.vehicle, a = v.auction, p = v.pricing, aucName = v.platform === 'copart' ? 'Copart' : 'IAAI';
    const cur = v.currency, M = (n) => money(n, cur);
    const toField = ctx.toField || ((n) => n);   // сума з лота → значення, яке підставляється в поле калькулятора
    let when;
    if (a.finished) when = `<span class="lc-flag bad">Торги завершені${a.outcome ? ': ' + esc(a.outcome) : ''}</span>`;
    else if (a.date) when = `Торги: <b>${fmtDateTime(a.date)}</b> (Київ)${a.is_timed ? ' · онлайн-торги' : ''}`;
    else when = '<span class="lc-flag warn">Дата торгів ще не призначена</span>';

    const priceBits = [];
    if (a.finished && p.sold_price) priceBits.push(`<span>Продано за <b>${M(p.sold_price)}</b></span>`);
    else if (p.current_bid) priceBits.push(`<span>Поточна ставка <b>${M(p.current_bid)}</b></span>`);
    else priceBits.push('<span class="muted">Ставок ще немає</span>');
    if (p.buy_now && !a.finished) priceBits.push(`<span>Buy Now <b>${M(p.buy_now)}</b></span>`);
    if (p.estimate && p.estimate.median) priceBits.push(`<span class="muted">Ринкова оцінка ${M(p.estimate.from)}–${M(p.estimate.to)} (медіана ${M(p.estimate.median)})</span>`);

    const btns = [];
    if (p.current_bid && !a.finished) btns.push(`<button type="button" data-price="${toField(p.current_bid)}" data-cur="${cur}" data-note="${esc(M(p.current_bid))}" data-kind="bid" class="${ctx.price.kind === 'bid' ? 'on' : ''}">Ставка ${M(p.current_bid)}</button>`);
    if (p.buy_now && !a.finished) btns.push(`<button type="button" data-price="${toField(p.buy_now)}" data-cur="${cur}" data-note="${esc(M(p.buy_now))}" data-kind="buy_now" class="${ctx.price.kind === 'buy_now' ? 'on' : ''}">Порахувати за Buy Now ${M(p.buy_now)}</button>`);
    if (a.finished && p.sold_price) btns.push(`<button type="button" data-price="${toField(p.sold_price)}" data-cur="${cur}" data-note="${esc(M(p.sold_price))}" data-kind="sold" class="on">Фінальна ціна ${M(p.sold_price)}</button>`);

    const chips = [];
    chips.push(`<li class="ok"><span class="k">Рік</span><b>${v.year || '—'}</b><span class="s">${v.year ? '✓' : '!'}</span></li>`);
    chips.push(`<li class="${v.fuel ? 'ok' : 'warn'}"><span class="k">Паливо</span><b>${v.fuel ? FUEL_NAME[v.fuel] : '—'}</b><span class="s">${v.fuel ? '✓' : '!'}</span>${v.fuel_raw ? `<em>${esc(v.fuel_raw)}</em>` : '<em>Оберіть вручну</em>'}</li>`);
    if (v.fuel === 'electric') chips.push('<li class="warn"><span class="k">Батарея</span><b>вручну</b><span class="s">!</span><em>Введіть ємність у kWh</em></li>');
    else chips.push(`<li class="${v.engine_l ? 'ok' : 'warn'}"><span class="k">Двигун</span><b>${v.engine_l ? v.engine_l + ' л' : '—'}</b><span class="s">${v.engine_l ? '✓' : '!'}</span>${v.engine_l ? '' : '<em>Введіть об\'єм вручну</em>'}</li>`);
    if (ctx.locChips) chips.push(ctx.locChips);
    else {
      const site = ctx.site;
      chips.push(`<li class="${site.site && !site.approx ? 'ok' : 'warn'}"><span class="k">Локація</span><b>${esc(site.site || v.location.display || '—')}</b><span class="s">${site.site && !site.approx ? '✓' : '!'}</span>` +
        `<em>${site.site ? (site.approx ? 'Найближчий майданчик у списку — перевірте' : esc(v.location.display)) : 'Немає в нашому списку — оберіть вручну'}</em></li>`);
    }
    chips.push(`<li class="${ctx.price.value ? 'ok' : 'warn'}"><span class="k">Ціна</span><b>${ctx.price.value ? M(ctx.price.value) : 'вручну'}</b><span class="s">${ctx.price.value ? '✓' : '!'}</span>` +
      `<em>${{ bid: 'Поточна ставка', buy_now: 'Buy Now', sold: 'Фінальна ціна' }[ctx.price.kind] || 'Ставок немає — введіть вручну'}${ctx.priceExtra ? ' · ' + esc(ctx.priceExtra) : ''}</em></li>`);

    const buyNowNote = p.buy_now && !a.finished
      ? `<p class="lc-note">💡 Це лот із <b>Buy Now</b>: можна купити одразу за ${M(p.buy_now)}. ${ctx.price.kind === 'buy_now' ? 'Зараз розрахунок за Buy Now.' : 'Натисніть кнопку, щоб порахувати за цією ціною.'}</p>` : '';
    const regionNote = ctx.tab === 'ca' && cur !== 'CAD' ? '<p class="lc-note warn">🇺🇸 Це лот зі США (суми в USD). Для розрахунку з США відкрийте вкладку «Україна».</p>'
      : ctx.tab !== 'ca' && cur === 'CAD' ? '<p class="lc-note warn">🇨🇦 Це лот із Канади (суми в CAD). Для точного розрахунку відкрийте вкладку «Канада».</p>' : '';
    const finishedNote = a.finished ? '<p class="lc-note warn">⚠ Торги за цим лотом уже завершилися — розрахунок орієнтовний.</p>' : '';

    return `<div class="lotcard">
      <div class="lc-top">
        ${v.photo ? `<img class="lc-photo" src="${esc(v.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
        <div class="lc-main">
          <strong>${esc(v.title || `Лот ${v.lot}`)}</strong>
          <div class="lc-meta"><span>${aucName} · лот ${esc(v.lot)}</span>${v.vin ? `<span>VIN ${esc(v.vin)}</span>` : ''}${v.odometer_mi ? `<span>${Math.round(v.odometer_mi).toLocaleString('uk-UA')} mi</span>` : ''}${v.damage ? `<span>${esc(v.damage)}</span>` : ''}</div>
          <div class="lc-when">${when}</div>
          <div class="lc-prices">${priceBits.join('')}</div>
        </div>
      </div>
      ${btns.length ? `<div class="lc-btns">${btns.join('')}</div>` : ''}
      ${buyNowNote}${finishedNote}${regionNote}
      <ul class="chips">${chips.join('')}</ul>
      ${renderHistory(d.history, cur)}
    </div>`;
  }

  window.LotApi = { enabled, fetchLot, mapSite, pickPrice, renderCard, renderHistory, esc, money, plural, fmtDate, fmtDateTime, cfg };
})();
