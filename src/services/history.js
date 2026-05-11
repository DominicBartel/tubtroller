// HistoryService — persists temperature readings and events to SQLite.
//
// Readings are stored at the configured interval and can be queried
// with automatic downsampling for longer time ranges.

const fs   = require('fs')
const path = require('path')
const Database = require('better-sqlite3')

class HistoryService {
  constructor(dbPath) {
    const resolved = path.resolve(process.cwd(), dbPath)
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    this._db = new Database(resolved)
    this._db.pragma('journal_mode = WAL')
    this._init()
    console.log(`[history] Database at ${resolved}`)
  }

  // ─── schema ─────────────────────────────────────────────────────────────────

  _init() {
    this._db.exec(`
      CREATE TABLE IF NOT EXISTS readings (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        ts        INTEGER NOT NULL,
        temp      REAL,
        setpoint  REAL,
        pump_on   INTEGER NOT NULL DEFAULT 0,
        heater_on INTEGER NOT NULL DEFAULT 0,
        flow_on   INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS events (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        ts   INTEGER NOT NULL,
        type TEXT NOT NULL,
        data TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_readings_ts ON readings(ts);
      CREATE INDEX IF NOT EXISTS idx_events_ts   ON events(ts);
    `)

    this._insertReading = this._db.prepare(`
      INSERT INTO readings (ts, temp, setpoint, pump_on, heater_on, flow_on)
      VALUES (@ts, @temp, @setpoint, @pump_on, @heater_on, @flow_on)
    `)

    this._insertEvent = this._db.prepare(`
      INSERT INTO events (ts, type, data) VALUES (@ts, @type, @data)
    `)
  }

  // ─── writes ─────────────────────────────────────────────────────────────────

  recordReading(state) {
    this._insertReading.run({
      ts:        Date.now(),
      temp:      state.currentTemp,
      setpoint:  state.setpoint,
      pump_on:   state.pumpOn   ? 1 : 0,
      heater_on: state.heaterOn ? 1 : 0,
      flow_on:   state.flowDetected ? 1 : 0,
    })
  }

  recordEvent(type, data = {}) {
    this._insertEvent.run({
      ts:   Date.now(),
      type,
      data: JSON.stringify(data),
    })
  }

  // ─── reads ──────────────────────────────────────────────────────────────────

  // Returns temperature readings over a period.
  // period: '1h' | '24h' | '7d' | '30d'
  // Automatically downsamples to ~300 points for chart performance.
  getReadings(period = '24h') {
    const since = periodToMs(period)
    const from  = Date.now() - since

    const rows = this._db.prepare(
      'SELECT ts, temp, setpoint, pump_on, heater_on FROM readings WHERE ts >= ? ORDER BY ts ASC'
    ).all(from)

    return downsample(rows, 300)
  }

  getEvents(period = '24h', limit = 200) {
    const since = periodToMs(period)
    const from  = Date.now() - since

    return this._db.prepare(
      'SELECT ts, type, data FROM events WHERE ts >= ? ORDER BY ts DESC LIMIT ?'
    ).all(from, limit).map(row => ({
      ts:   row.ts,
      type: row.type,
      data: JSON.parse(row.data || '{}'),
    }))
  }

  // Returns the most recent reading
  getLatestReading() {
    return this._db.prepare(
      'SELECT * FROM readings ORDER BY ts DESC LIMIT 1'
    ).get() ?? null
  }

  // Summary stats for a period
  getStats(period = '24h') {
    const since = periodToMs(period)
    const from  = Date.now() - since

    return this._db.prepare(`
      SELECT
        MIN(temp) AS min_temp,
        MAX(temp) AS max_temp,
        AVG(temp) AS avg_temp,
        SUM(heater_on) * 10.0 / 60 AS heater_minutes,
        SUM(pump_on)   * 10.0 / 60 AS pump_minutes,
        COUNT(*) AS samples
      FROM readings WHERE ts >= ?
    `).get(from)
  }

  getSetting(key, defaultVal = null) {
    const row = this._db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    if (!row) return defaultVal
    try { return JSON.parse(row.value) } catch { return row.value }
  }

  setSetting(key, value) {
    this._db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value))
  }

  destroy() {
    this._db.close()
  }
}

// ─── helpers ────────────────────────────────────────────────────────────────

function periodToMs(period) {
  const map = { '1h': 3600e3, '24h': 86400e3, '7d': 7*86400e3, '30d': 30*86400e3 }
  return map[period] ?? 86400e3
}

// Reduce rows to at most maxPoints by averaging buckets
function downsample(rows, maxPoints) {
  if (rows.length <= maxPoints) return rows
  const step = Math.ceil(rows.length / maxPoints)
  const result = []
  for (let i = 0; i < rows.length; i += step) {
    const bucket = rows.slice(i, i + step)
    const avg = v => bucket.reduce((s, r) => s + (r[v] ?? 0), 0) / bucket.length
    result.push({
      ts:        bucket[0].ts,
      temp:      parseFloat(avg('temp').toFixed(2)),
      setpoint:  bucket[0].setpoint,
      pump_on:   bucket[0].pump_on,
      heater_on: bucket[0].heater_on,
    })
  }
  return result
}

module.exports = { HistoryService }
