-- Kavana database (Cloudflare D1, which is SQLite).
-- All times are INTEGER milliseconds since 1970-01-01 UTC.
-- Safe to run more than once: every statement uses IF NOT EXISTS.

-- One row per davening session shown in the app.
-- A session can be built from several pen recordings (merged when < 10 min apart).
CREATE TABLE IF NOT EXISTS sessions (
  id            TEXT PRIMARY KEY,         -- 'p-<boot>-<sid>' for pen sessions, 'c-...' for CSV imports
  pen_sid       TEXT,                     -- '<boot>:<sid>' of the first pen recording in it
  start_ms      INTEGER,                  -- null only if the time is unknown and the pen clock was useless
  end_ms        INTEGER,
  tefillah      TEXT,                     -- 'shacharis' | 'mincha' | 'maariv' | null
  tefillah_user INTEGER NOT NULL DEFAULT 0, -- 1 = the user picked it, so re-processing keeps it
  time_unknown  INTEGER NOT NULL DEFAULT 0,
  excluded      INTEGER NOT NULL DEFAULT 0, -- "Don't count this one"
  deleted       INTEGER NOT NULL DEFAULT 0,
  feeling       INTEGER,                  -- 1..5 or null
  label_json    TEXT,                     -- the owner's own count for tuning: {minutes, marks, lines, where}
  metrics_json  TEXT,                     -- core/score.js sessionMetrics() result
  detect_json   TEXT,                     -- core/detect.js result (times converted to ms since epoch)
  created_ms    INTEGER NOT NULL,
  updated_ms    INTEGER NOT NULL,
  source        TEXT NOT NULL DEFAULT 'pen' CHECK (source IN ('pen', 'csv'))
);
CREATE INDEX IF NOT EXISTS sessions_start ON sessions(start_ms);
CREATE INDEX IF NOT EXISTS sessions_updated ON sessions(updated_ms);

-- Every pen recording exactly as it came off the pen, so it can be re-processed later.
-- Kept even when the recording was too short to become a session (session_id is then null).
CREATE TABLE IF NOT EXISTS raw_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    TEXT,                     -- sessions.id, or null if dropped (< 2 min after merging)
  pen_boot      INTEGER NOT NULL,
  pen_sid       TEXT NOT NULL,
  pen_t0        REAL NOT NULL,            -- pen clock at start; part of the key, so a new or wiped pen
                                          -- that repeats a boot number + session id is still new
  meta_json     TEXT NOT NULL,            -- the pen's kvm<sid> meta
  hello_json    TEXT,                     -- the pen's @H hello at upload time (for clock fixing)
  phone_now_ms  INTEGER,                  -- phone clock at upload time
  start_ms      INTEGER,                  -- after clock fixing
  end_ms        INTEGER,
  time_unknown  INTEGER NOT NULL DEFAULT 0,
  bytes_b64     TEXT NOT NULL,            -- all data chunks joined, base64
  chunks_json   TEXT,                     -- the same data as a JSON list of base64 chunks (exact chunk boundaries)
  received_ms   INTEGER NOT NULL,
  error         TEXT,                     -- why processing failed, if it did (raw data is still kept)
  UNIQUE (pen_boot, pen_sid, pen_t0)      -- uploading the same recording twice never duplicates it
);
CREATE INDEX IF NOT EXISTS raw_logs_session ON raw_logs(session_id);
CREATE INDEX IF NOT EXISTS raw_logs_start ON raw_logs(start_ms);

-- Double-tap marks ("I want to learn this word").
CREATE TABLE IF NOT EXISTS marks (
  id            TEXT PRIMARY KEY,         -- '<session id>-<t_ms>'
  session_id    TEXT NOT NULL,
  t_ms          INTEGER NOT NULL,         -- for time-unknown sessions: ms since the recording began
  t_sec         REAL,                     -- seconds from the first movement (what core/position.js uses)
  duration_sec  REAL,                     -- the session's active length then (for learnTimeline)
  section_guess TEXT,
  confidence    REAL,
  section       TEXT,                     -- what the user confirmed or picked
  confirmed     INTEGER NOT NULL DEFAULT 0,
  guess_json    TEXT,                     -- full estimatePosition() result (paragraph, candidates)
  updated_ms    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS marks_session ON marks(session_id);

-- Saved words to learn.
CREATE TABLE IF NOT EXISTS words (
  id            TEXT PRIMARY KEY,
  hebrew        TEXT NOT NULL,
  meaning       TEXT,
  source_ref    TEXT,
  created_ms    INTEGER NOT NULL,
  quiz_right    INTEGER NOT NULL DEFAULT 0,
  quiz_wrong    INTEGER NOT NULL DEFAULT 0,
  deleted       INTEGER NOT NULL DEFAULT 0,
  updated_ms    INTEGER NOT NULL
);

-- The 3 quick questions after each sync.
CREATE TABLE IF NOT EXISTS checkins (
  session_id    TEXT PRIMARY KEY,
  minyan        INTEGER,                  -- 1 yes, 0 no, null not answered
  bed_before_11 INTEGER,
  phone_before  INTEGER,
  updated_ms    INTEGER NOT NULL
);

-- App settings as JSON values: params, startPoints, timeline, tz, calibration.
CREATE TABLE IF NOT EXISTS settings (
  k             TEXT PRIMARY KEY,
  v_json        TEXT NOT NULL
);

-- Last thing we heard from the pen (battery, free space, firmware version).
CREATE TABLE IF NOT EXISTS pen_status (
  k             TEXT PRIMARY KEY,
  v_json        TEXT NOT NULL
);

-- Sessions removed by re-processing or merging, so a phone syncing with ?since= removes them too.
CREATE TABLE IF NOT EXISTS tombstones (
  kind          TEXT NOT NULL,            -- 'session'
  id            TEXT NOT NULL,
  deleted_ms    INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
);

-- Battery and storage at every sync, so the app can show the real drain rate.
CREATE TABLE IF NOT EXISTS pen_battery (
  ms            INTEGER PRIMARY KEY,      -- phone time of the sync
  bat           REAL,                     -- 0..100
  free          INTEGER,                  -- free storage bytes
  fw            TEXT
);

-- Optional "back up to my server": a copy of the phone's whole Kavana database
-- (gzip, base64), split into parts so each row stays well under D1's size limits.
CREATE TABLE IF NOT EXISTS backups (
  part INTEGER PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backup_info (
  k INTEGER PRIMARY KEY CHECK (k = 1),
  ms INTEGER NOT NULL,
  parts INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  sha TEXT NOT NULL,
  counts_json TEXT
);
