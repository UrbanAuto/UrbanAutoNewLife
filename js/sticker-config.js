/* Налаштування Free Window Sticker (цей файл потрапляє в git — ключ API тут НЕ зберігайте).
 *
 * endpoint — адреса вашого проксі (Cloudflare Worker з папки worker/), напр. 'https://sticker.example.workers.dev'.
 *            З ним ключ API лежить на сервері, а сторінка показує PDF і зрозумілі помилки.
 * Для локальної роботи ключ можна покласти в js/sticker-config.local.js (він у .gitignore):
 *   window.STICKER_CONFIG = { apiKey: 'ВАШ_КЛЮЧ' };
 */
window.STICKER_CONFIG = { endpoint: '', apiKey: '' };
