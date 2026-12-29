-- Міграція: id повідомлень Telegram (для видалення) і ознака «видалено адміністратором»
ALTER TABLE alerts ADD COLUMN msg_chat TEXT;
ALTER TABLE alerts ADD COLUMN msg_id INTEGER;
ALTER TABLE alerts ADD COLUMN deleted_at TEXT;
