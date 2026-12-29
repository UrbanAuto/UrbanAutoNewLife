-- База закріплених пошуків (Cloudflare D1)
CREATE TABLE IF NOT EXISTS managers (
  name       TEXT PRIMARY KEY,
  chat_id    TEXT,
  link_code  TEXT UNIQUE,
  linked_at  TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS watches (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  manager         TEXT NOT NULL,
  tg_username     TEXT,                          -- нік менеджера в Telegram (без @), для згадки в сповіщенні
  platform        TEXT NOT NULL DEFAULT '',      -- '', 'copart', 'iaai'
  make            TEXT,
  model           TEXT,
  query           TEXT,                          -- вільний пошук / VIN
  year_from       INTEGER,
  year_to         INTEGER,
  price_max       INTEGER,
  note            TEXT,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_checked_at TEXT,
  last_found      INTEGER,
  last_error      TEXT
);
CREATE INDEX IF NOT EXISTS idx_watches_active ON watches(active);

CREATE TABLE IF NOT EXISTS alerts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  watch_id   INTEGER NOT NULL,
  platform   TEXT NOT NULL,
  lot        TEXT NOT NULL,
  auction_at TEXT NOT NULL,
  title      TEXT,
  location   TEXT,
  price      INTEGER,
  buy_now    INTEGER,
  currency   TEXT,                          -- USD | CAD (лоти Канади)
  calc       TEXT,                          -- JSON: розрахунок «під ключ» за Buy Now
  url        TEXT,
  found_at   TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at    TEXT,
  msg_chat   TEXT,                          -- чат, куди надіслано повідомлення про лот
  msg_id     INTEGER,                       -- id повідомлення в Telegram (щоб видалити)
  deleted_at TEXT,                          -- адміністратор прибрав лот (рядок лишається, щоб лот не надсилався знову)
  UNIQUE (watch_id, platform, lot, auction_at)
);
CREATE INDEX IF NOT EXISTS idx_alerts_watch ON alerts(watch_id, sent_at);
