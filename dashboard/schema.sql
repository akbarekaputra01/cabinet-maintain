-- Skema SQLite untuk CABTAIN Dashboard (mudah dimigrasi ke PostgreSQL)
-- Padanan PostgreSQL:
--   INTEGER PRIMARY KEY AUTOINCREMENT -> SERIAL / BIGSERIAL PRIMARY KEY
--   TEXT -> TEXT / VARCHAR
--   INTEGER (0/1) -> BOOLEAN / INTEGER

CREATE TABLE IF NOT EXISTS cabinets (
  cabinet_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  lock_status TEXT NOT NULL DEFAULT 'LOCKED',       -- LOCKED | UNLOCKED | WAITING_TAP_OUT
  door_status TEXT NOT NULL DEFAULT 'CLOSED',       -- OPEN | CLOSED
  forced_open_alarm INTEGER NOT NULL DEFAULT 0,     -- 0 = aman, 1 = alarm pembukaan paksa
  online INTEGER NOT NULL DEFAULT 0,                -- 0 = offline, 1 = online
  last_uid TEXT,
  last_event TEXT,
  last_event_at TEXT,                               -- ISO-8601 UTC timestamp
  waiting_tap_out_since TEXT,                       -- ISO-8601 UTC saat pintu ditutup & mulai timer 30 dtk
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS card_users (
  uid TEXT PRIMARY KEY,                             -- Format uppercase: AA:BB:CC:DD
  owner_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS access_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cabinet_id TEXT NOT NULL,
  uid TEXT,
  event TEXT NOT NULL,
  door_status TEXT NOT NULL,
  device_timestamp INTEGER NOT NULL DEFAULT 0,      -- Unix epoch detik dari ESP32 (0 jika belum sync NTP)
  received_at TEXT NOT NULL,                        -- ISO-8601 UTC saat backend menerima event
  source TEXT NOT NULL DEFAULT 'mqtt',              -- mqtt | simulator
  raw_payload TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_access_logs_cabinet_received
  ON access_logs (cabinet_id, received_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_access_logs_event
  ON access_logs (event);
