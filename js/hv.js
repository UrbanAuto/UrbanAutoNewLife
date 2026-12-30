/* Спецтехніка (екскаватори, навантажувачі, трактори, комбайни…): ОРІЄНТОВНЕ розмитнення в Україні.
 * Логіка як у брокерів: митна вартість = ціна техніки + витрати до кордону України;
 * ввізне мито = ставка за кодом УКТЗЕД × митна вартість; ПДВ 20% = (митна вартість + мито) × 20%. Акцизу немає.
 *
 * Логістику (трал, Литва → Україна) менеджер запитує в Нікіти й вводить вручну.
 * Для митної вартості береться вся введена логістика (консервативно: у декларації лише частка до кордону).
 *
 * Ставки мита — Митний тариф України (Закон № 2697-IX), станом на 30.12.2026 (довідка qdpro.com.ua).
 * Ставка редагується вручну: для техніки з ЄС (EUR.1 / декларація походження) вона може бути нижчою,
 * а точний код УКТЗЕД завжди підтверджує митний брокер.
 */
const HV_VAT = 0.20;
const HV_BEP = 650;   // БЕП, $ — фіксований збір (як у вкладці «Європа»), не редагується
const HV_RATES_DATE = '30.12.2026';
const HV_OTHER = 'other';
const HV_GROUPS = [
  { label: 'Будівельна та дорожня техніка', items: [
    { id: 'exc-track', name: 'Міні-екскаватор / екскаватор гусеничний', code: '8429 52 10 00', duty: 0,
      hint: 'Екскаватори з поворотом верхньої частини на 360° (у т.ч. міні-екскаватори) — товарна позиція 8429 52.' },
    { id: 'exc-other', name: 'Екскаватор колісний / інший', code: '8429 52 90 00', duty: 0, hint: 'Екскаватори з поворотом на 360°, не гусеничні.' },
    { id: 'loader-track', name: 'Фронтальний навантажувач гусеничний', code: '8429 51 91 00', duty: 0,
      hint: 'Код 8429 51 91 00 — гусеничні одноківшові фронтальні навантажувачі. Ставка така сама (0%), як для екскаваторів 8429 52.' },
    { id: 'loader-wheel', name: 'Фронтальний навантажувач колісний', code: '8429 51 99 00', duty: 0, hint: 'Одноківшові фронтальні навантажувачі, крім гусеничних.' },
    { id: 'dozer', name: 'Бульдозер', code: '8429 11 00 00', duty: 0, hint: '8429 11 00 00 — гусеничний; інші бульдозери — 8429 19 00 00 (теж 0%).' },
    { id: 'grader', name: 'Грейдер', code: '8429 20 00 00', duty: 0, hint: 'Самохідні грейдери та планувальники.' },
    { id: 'roller', name: 'Дорожній каток', code: '8429 40 10 00', duty: 0, hint: '8429 40 10 00 — вібраційні; інші катки — 8429 40 30 00 (теж 0%).' },
    { id: 'forklift', name: 'Навантажувач вилковий / телескопічний', code: '8427 20 11 00', duty: 5,
      hint: 'Автонавантажувачі підвищеної прохідності (8427 20). Телескопічні навантажувачі часто потрапляють сюди — код підтверджує брокер.' },
  ] },
  { label: 'Сільгосптехніка', items: [
    { id: 'tractor-ag', name: 'Трактор колісний с/г, 37–75 кВт', code: '8701 93 10 00', duty: 10,
      hint: 'Колісні трактори для сільгоспробіт потужністю 37–75 кВт — єдина категорія тракторів зі ставкою 10%.' },
    { id: 'tractor-other', name: 'Трактор (інша потужність, гусеничний)', code: '8701 95 90 00', duty: 0,
      hint: 'Колісні трактори іншої потужності: 8701 91/92/94/95 90 00; гусеничні: 8701 30 00 00 — усі 0%.' },
    { id: 'combine', name: 'Комбайн зерновий', code: '8433 51 00 00', duty: 0, hint: 'Комбайни для збирання сільгоспкультур, 8433 51 00 00.' },
  ] },
  { label: 'Інше', items: [
    { id: HV_OTHER, name: 'Інша техніка (код і ставку вказати вручну)', code: '', duty: 0,
      hint: 'Введіть код УКТЗЕД і ставку мита вручну — перевірте їх у брокера.' },
  ] },
];
const HV_ITEMS = HV_GROUPS.flatMap((g) => g.items);
const hvItem = (id) => HV_ITEMS.find((i) => i.id === id) || HV_ITEMS[0];

/* Чиста функція (без DOM). Усі суми в USD. Послуга компанії та БЕП — фіксовані збори, у митну вартість не входять. logistics = null, якщо ще не запитано в Urban Auto. */
function calcHvBreakdown({ price, logistics, service, bep = HV_BEP, dutyPct }) {
  price = num(price); service = num(service); bep = num(bep);
  const hasLogistics = logistics !== null && logistics !== undefined && String(logistics).trim() !== '' && num(logistics) > 0;
  const log = hasLogistics ? num(logistics) : 0;
  const pct = Math.max(0, Number(dutyPct) || 0);
  const customsValue = price + log;
  const duty = customsValue * pct / 100;
  const vat = (customsValue + duty) * HV_VAT;
  const customs = duty + vat;
  const total = price + log + service + bep + customs;
  return { price, logistics: log, hasLogistics, service, bep, pct, customsValue, duty, vat, customs, total };
}

const hvState = { cur: 'EUR', rateTouched: false };

function hvFillTypes() {
  $('hvType').innerHTML = HV_GROUPS.map((g) =>
    `<optgroup label="${g.label}">${g.items.map((i) => `<option value="${i.id}">${i.name}</option>`).join('')}</optgroup>`).join('');
}

/* Курс EUR → USD: по замовчуванню як у вкладці «Європа» (NBP/НБУ), вручну можна змінити */
function hvSyncRate() {
  if (hvState.rateTouched) return;
  const r = Number($('euRate') && $('euRate').value);
  if (r > 0) { $('hvRate').value = r; hvCalc(); }
}

function hvApplyType() {
  const it = hvItem($('hvType').value);
  const other = it.id === HV_OTHER;
  $('hvCodeField').hidden = !other;
  $('hvDuty').value = it.duty;   // вибір типу завжди підставляє ставку за кодом (потім її можна змінити вручну)
  $('hvCodeInfo').textContent = other ? it.hint : `УКТЗЕД ${it.code} · мито ${it.duty}% · ПДВ 20%. ${it.hint}`;
  hvCalc();
}

const hvToUsd = (v) => (hvState.cur === 'EUR' ? num(v) * (Number($('hvRate').value) > 0 ? Number($('hvRate').value) : 1.08) : num(v));

function hvCalc() {
  const it = hvItem($('hvType').value);
  const logRaw = $('hvLogistics').value;
  const r = calcHvBreakdown({
    price: hvToUsd($('hvPrice').value),
    logistics: String(logRaw).trim() === '' ? null : hvToUsd(logRaw),
    service: $('hvService').value,
    dutyPct: $('hvDuty').value,
  });
  const cur = hvState.cur === 'EUR' ? ` <em>${fmt.format(num($('hvPrice').value))} €</em>` : '';
  const rows = [
    [`Вартість техніки${cur}`, usd(r.price)],
    ['Логістика', r.hasLogistics ? usd(r.logistics) : '<span class="hv-ask">запросити в Нікіти</span>'],
  ];
  if (r.service > 0) rows.push(['Послуга компанії', usd(r.service)]);
  if (r.bep > 0) rows.push(['БЕП', usd(r.bep)]);
  rows.push(['Розмитнення', usd(r.customs)]);
  $('hvRows').innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  $('hvCustomsValue').textContent = usd(r.customsValue);
  $('hvDutyLabel').textContent = `Ввізне мито (${Number(r.pct.toFixed(2))}%)`;
  $('hvDutySum').textContent = usd(r.duty);
  $('hvVatSum').textContent = usd(r.vat);
  $('hvCustomsTotal').textContent = usd(r.customs);
  $('hvTotal').textContent = usd(r.total);
  $('hvTotalLabel').textContent = r.hasLogistics ? 'Загальна сума' : 'Загальна сума без логістики';
  $('hvLogWarn').hidden = r.hasLogistics;
  $('hvPricePfx').textContent = hvState.cur === 'EUR' ? '€' : '$';
  $('hvLogPfx').textContent = hvState.cur === 'EUR' ? '€' : '$';
  $('hvRateField').hidden = hvState.cur !== 'EUR';

  // Дані для кнопки «Копіювати» (js/copy.js)
  const name = $('hvName').value.trim();
  const code = it.id === HV_OTHER ? $('hvCode').value.trim() : it.code;
  const kind = it.id === HV_OTHER ? 'Інша техніка' : it.name;
  window.copyHv = {
    head: ['❗❗❗ ОРІЄНТОВНИЙ ПРОРАХУНОК ❗❗❗',
      `Техніка : ${kind}${code ? ` (УКТЗЕД ${code})` : ''}${name ? ` · ${name}` : ''}`,
      'Маршрут : Литва → Україна'],
    lines: [
      ['Вартість техніки', r.price],
      ['Логістика', r.hasLogistics ? r.logistics : 'запросити в Нікіти'],
      ...(r.service > 0 ? [['Послуга компанії', r.service]] : []),
      ...(r.bep > 0 ? [['БЕП', r.bep]] : []),
      [`Ввізне мито (${Number(r.pct.toFixed(2))}%)`, r.duty],
      ['ПДВ 20%', r.vat],
    ],
    total: r.total,
    totalLabel: r.hasLogistics ? 'РАЗОМ ПІД КЛЮЧ' : 'РАЗОМ БЕЗ ЛОГІСТИКИ',
  };
}

$('hvCurSeg').addEventListener('click', (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  $('hvCurSeg').querySelectorAll('button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
  hvState.cur = b.dataset.value; hvCalc();
});
$('hvType').addEventListener('change', hvApplyType);
$('hvRate').addEventListener('input', () => { hvState.rateTouched = true; });
['hvPrice', 'hvLogistics', 'hvService', 'hvDuty', 'hvRate', 'hvName', 'hvCode'].forEach((id) => {
  $(id).addEventListener('input', hvCalc); $(id).addEventListener('change', hvCalc);
});
document.addEventListener('modechange', (ev) => { if (ev.detail === 'hv') hvSyncRate(); });

window.calcHvBreakdown = calcHvBreakdown;   // для тестів
hvFillTypes();
$('hvType').value = 'exc-track';
hvApplyType();
hvSyncRate();
window.addEventListener('load', () => setTimeout(hvSyncRate, 1500));   // курс із вкладки «Європа» приходить асинхронно
