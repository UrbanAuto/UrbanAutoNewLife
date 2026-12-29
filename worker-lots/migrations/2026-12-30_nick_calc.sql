-- Міграція для вже створеної бази: нік менеджера й розрахунок за Buy Now
ALTER TABLE watches ADD COLUMN tg_username TEXT;
ALTER TABLE alerts ADD COLUMN calc TEXT;
