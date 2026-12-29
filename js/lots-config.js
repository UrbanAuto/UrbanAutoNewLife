/* Налаштування сервісу лотів і закріплених пошуків (потрапляє в git — секрети тут НЕ зберігайте).
 *
 * endpoint — Cloudflare Worker «urban-auto-lots» (папка worker-lots/). Ключ Apibara й код доступу команди лежать
 *            у секретах воркера. Порожньо — калькулятор працює як раніше: лише за slug посилання Copart.
 * Для локальної роботи з іншим воркером адресу можна вказати в js/lots-config.local.js (він у .gitignore):
 *   window.LOTS_CONFIG = { endpoint: 'http://localhost:8788' };
 */
window.LOTS_CONFIG = { endpoint: 'https://urban-auto-lots.urbanauto66.workers.dev' };
