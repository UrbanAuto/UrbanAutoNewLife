# urban-auto-lots — сервіс лотів і закріплених пошуків

Cloudflare Worker + D1. Дані Copart та IAAI беруться з [Apibara.tech](https://apibara.tech/en/products/vehicle-auction-data-api/docs).
Ключ Apibara лежить лише в секреті воркера: у код сайту й у GitHub він не потрапляє.

## Що робить
| Маршрут | Призначення |
|---|---|
| `GET /lot?url=…` | Лот за посиланням Copart (.com і .ca) / IAAI: авто, ставка, Buy Now, оцінка, історія торгів. Лише з дозволених сайтів (Origin). Для лотів Канади суми — в CAD (`currency: "CAD"`) |
| `GET /watches` | Усі закріплені пошуки («хто що шукає») + статуси. Потрібен заголовок `X-Team-Code` |
| `POST /watches` | Додати пошук: `{manager, tg_username, platform, make, model, query, year_from, year_to, price_max, note}`. `tg_username` — нік менеджера в Telegram (його відмічають у сповіщенні). Дату торгів вказувати не треба. Після створення пошук перевіряється одразу |
| `DELETE /watches/:id` | Прибрати пошук |
| `GET /watches/:id/alerts` | Знайдені лоти для пошуку |
| `POST /managers/link` | `{manager}` → посилання `t.me/<бот>?start=<код>` для підключення Telegram |
| `POST /tg/webhook` | Вхідні повідомлення бота (`/start <код>` прив'язує чат менеджера) |
| `POST /run` | Ручна перевірка всіх пошуків (з кодом команди) |
| cron `0 13 * * *` і `0 14 * * *` (UTC) | Раз на день о 16:00 за Києвом (воркер сам обирає потрібний із двох запусків — взимку 14:00 UTC, влітку 13:00 UTC): пошук лотів із майбутньою датою торгів → сповіщення в Telegram. Години налаштовуються змінною `CHECK_HOUR_KYIV` |

Для вашого кабінету: `GET /watches` із заголовком `X-Team-Code: <код>` повертає JSON зі списком усіх пошуків.

## Розгортання (один раз)
```bash
cd worker-lots
npx wrangler login
npx wrangler d1 create urban-auto-lots          # вставте database_id у wrangler.toml
npx wrangler d1 execute urban-auto-lots --remote --file=schema.sql
npx wrangler secret put APIBARA_KEY             # ключ Apibara
npx wrangler secret put TEAM_CODE               # код доступу команди (менеджери вводять його на сайті)
npx wrangler secret put TELEGRAM_BOT_TOKEN      # токен бота (@BotFather) — для сповіщень
npx wrangler secret put WEBHOOK_SECRET          # довільний рядок для підпису вебхука
npx wrangler deploy
```
Потім:
1. Адресу воркера впишіть у `js/lots-config.js` → `endpoint`.
2. У `wrangler.toml` вкажіть `TELEGRAM_BOT_USERNAME` (без @) і за потреби `TELEGRAM_GROUP_ID` (група для менеджерів без підключеного Telegram) та розгорніть ще раз.
3. **Куди йдуть сповіщення.** Воркер шле їх у чат із секрету `TELEGRAM_GROUP_ID` (id групи або особистого чату), вказуючи ім'я менеджера. Токен бота — секрет `TELEGRAM_BOT_TOKEN`.
   Зараз це бот `@urbanauto_tracking_bot` (Tracking): його вебхук зайнятий воркером `urban-auto-tracking`, тому ми лише **надсилаємо** повідомлення (`sendMessage`) і вебхук **не чіпаємо** (Telegram дозволяє один вебхук на бота).
4. *Необов'язково — особисті повідомлення менеджерам.* Потрібен бот із вільним вебхуком (окремий бот із BotFather): задайте секрети `WEBHOOK_SECRET`, змінну `TELEGRAM_BOT_USERNAME`
   й виставте вебхук: `https://api.telegram.org/bot<ТОКЕН>/setWebhook?url=<АДРЕСА_ВОРКЕРА>/tg/webhook&secret_token=<WEBHOOK_SECRET>`. Тоді з'явиться кнопка «Підключити Telegram»
   (менеджер натискає Start у боті, і сповіщення йдуть йому особисто).

## Сповіщення: нік і розрахунок за Buy Now
- У повідомленні в групі: «Менеджер: Імя @нік» (Telegram відмічає учасника групи за ніком).
- Для кожного лота з **Buy Now** додається один рядок: `🧮 Під ключ за Buy Now: ≈ $X` — фінальна сума за нашими калькуляторами (США → «Україна», Київ, без Бус і ремонту;
  лоти Канади → «Канада»). Без розписування. Якщо локації немає в таблиці логістики, пишеться «не пораховано (причина)».
- Розрахунок — `src/calc.js`, порт формул сайту; дані — `src/data.js` (генерується: `node scripts/build-data.mjs` після зміни цін/локацій на сайті).
  `node test/calc.test.mjs` порівнює порт із кодом сайту на тисячах випадкових вхідних даних і падає, якщо дані застаріли.
- Міграція вже створеної бази: `migrations/2026-12-30_nick_calc.sql`.

## Ліміти Apibara і витрата запитів
Тариф Basic дає 50 000 запитів на місяць. Витрата:
- **Закріплений пошук:** 1 запит на день (о 16:00) + 1 запит при створенні = ~31 запит на пошук на місяць. 60 пошуків ≈ 1 800 запитів (~4% ліміту). `MAX_PAGES` у змінних воркера (за замовчуванням 1) збільшує кількість сторінок по 20 лотів у перевірці — кожна сторінка це ще 1 запит.
- **Лот за посиланням у калькуляторі:** 2 запити (дані + історія), повторний лот протягом хвилини береться з кешу. 50 лінків на день ≈ 3 000 запитів на місяць (~6%).

## Локальна перевірка
```bash
cp .dev.vars.example .dev.vars     # заповніть ключ
npx wrangler d1 execute urban-auto-lots --local --file=schema.sql
npx wrangler dev --local --port 8788 --test-scheduled
node test/unit.mjs                 # юніт-тести
```
