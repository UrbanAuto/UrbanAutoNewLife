/* Налаштування Free Window Sticker (цей файл потрапляє в git — ключ API тут НЕ зберігайте).
 *
 * endpoint — проксі на Cloudflare Worker (папка worker/). Ключ API лежить у секреті Worker на сервері,
 *            тому стікер працює на будь-якому комп'ютері, а сторінка показує PDF і зрозумілі помилки.
 *            Worker відповідає лише запитам із дозволених сайтів (ALLOWED_ORIGINS у worker/wrangler.toml).
 * Для локальної роботи без проксі ключ можна покласти в js/sticker-config.local.js (він у .gitignore):
 *   window.STICKER_CONFIG = { apiKey: 'ВАШ_КЛЮЧ' };
 */
window.STICKER_CONFIG = { endpoint: 'https://urban-auto-sticker.urbanauto66.workers.dev', apiKey: '' };
