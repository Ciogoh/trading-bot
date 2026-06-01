// Database — SQLite persistence for trades, portfolio snapshots, and candles

import Database from 'better-sqlite3';
import { mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(__dirname, '..', 'data', 'trading-bot.db');

let db;

export function getDb() {
  if (db) return db;

  // Ensure data directory exists
  mkdirSync(dirname(DB_PATH), { recursive: true });

  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  initSchema();
  return db;
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL CHECK(side IN ('BUY', 'SELL')),
      strategy TEXT NOT NULL,
      quantity REAL NOT NULL,
      entry_price REAL NOT NULL,
      exit_price REAL,
      stop_loss REAL,
      take_profit REAL,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'CLOSED', 'STOPPED_OUT', 'TAKE_PROFIT')),
      pnl REAL DEFAULT 0,
      pnl_percent REAL DEFAULT 0,
      entry_time TEXT NOT NULL,
      exit_time TEXT,
      reason TEXT,
      exit_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS portfolio_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      cash REAL NOT NULL,
      equity REAL NOT NULL,
      unrealized_pnl REAL NOT NULL DEFAULT 0,
      realized_pnl REAL NOT NULL DEFAULT 0,
      positions_json TEXT
    );

    CREATE TABLE IF NOT EXISTS candles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL DEFAULT 0,
      interval TEXT NOT NULL DEFAULT '1m',
      UNIQUE(symbol, timestamp, interval)
    );

    CREATE INDEX IF NOT EXISTS idx_trades_symbol ON trades(symbol);
    CREATE INDEX IF NOT EXISTS idx_trades_strategy ON trades(strategy);
    CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status);
    CREATE INDEX IF NOT EXISTS idx_trades_entry_time ON trades(entry_time);
    CREATE INDEX IF NOT EXISTS idx_candles_symbol_ts ON candles(symbol, timestamp);
    CREATE INDEX IF NOT EXISTS idx_snapshots_ts ON portfolio_snapshots(timestamp);
  `);
}

// ─── Trade Operations ───────────────────────────────────────────────────────

const insertTradeStmt = () => getDb().prepare(`
  INSERT INTO trades (symbol, side, strategy, quantity, entry_price, stop_loss, take_profit, status, entry_time, reason)
  VALUES (@symbol, @side, @strategy, @quantity, @entryPrice, @stopLoss, @takeProfit, 'OPEN', @entryTime, @reason)
`);

const closeTradeStmt = () => getDb().prepare(`
  UPDATE trades SET exit_price = @exitPrice, status = @status, pnl = @pnl, pnl_percent = @pnlPercent,
                    exit_time = @exitTime, exit_reason = @exitReason
  WHERE id = @id
`);

export function insertTrade(trade) {
  const result = insertTradeStmt().run(trade);
  return result.lastInsertRowid;
}

export function closeTrade(id, exitData) {
  closeTradeStmt().run({ id, ...exitData });
}

export function getOpenTrades(symbol = null) {
  if (symbol) {
    return getDb().prepare('SELECT * FROM trades WHERE status = ? AND symbol = ? ORDER BY entry_time DESC').all('OPEN', symbol);
  }
  return getDb().prepare('SELECT * FROM trades WHERE status = ? ORDER BY entry_time DESC').all('OPEN');
}

export function getTradeHistory({ page = 1, limit = 20, symbol, strategy, status } = {}) {
  let query = 'SELECT * FROM trades WHERE 1=1';
  const params = [];

  if (symbol) {
    query += ' AND symbol = ?';
    params.push(symbol);
  }
  if (strategy) {
    query += ' AND strategy = ?';
    params.push(strategy);
  }
  if (status === 'win') {
    query += ' AND pnl > 0 AND status != ?';
    params.push('OPEN');
  } else if (status === 'loss') {
    query += ' AND pnl <= 0 AND status != ?';
    params.push('OPEN');
  }

  // Get total count
  const countQuery = query.replace('SELECT *', 'SELECT COUNT(*) as count');
  const { count } = getDb().prepare(countQuery).get(...params);

  query += ' ORDER BY entry_time DESC LIMIT ? OFFSET ?';
  params.push(limit, (page - 1) * limit);

  const trades = getDb().prepare(query).all(...params);

  return { trades, total: count, page, limit, totalPages: Math.ceil(count / limit) };
}

export function getTradeStats() {
  const stats = getDb().prepare(`
    SELECT
      COUNT(*) as totalTrades,
      SUM(CASE WHEN status != 'OPEN' THEN 1 ELSE 0 END) as closedTrades,
      SUM(CASE WHEN pnl > 0 AND status != 'OPEN' THEN 1 ELSE 0 END) as wins,
      SUM(CASE WHEN pnl <= 0 AND status != 'OPEN' THEN 1 ELSE 0 END) as losses,
      COALESCE(SUM(CASE WHEN status != 'OPEN' THEN pnl ELSE 0 END), 0) as totalPnl,
      COALESCE(AVG(CASE WHEN status != 'OPEN' THEN pnl_percent ELSE NULL END), 0) as avgPnlPercent,
      COALESCE(MAX(CASE WHEN status != 'OPEN' THEN pnl ELSE NULL END), 0) as bestTrade,
      COALESCE(MIN(CASE WHEN status != 'OPEN' THEN pnl ELSE NULL END), 0) as worstTrade,
      SUM(CASE WHEN status = 'OPEN' THEN 1 ELSE 0 END) as openPositions
    FROM trades
  `).get();

  stats.winRate = stats.closedTrades > 0
    ? (stats.wins / stats.closedTrades * 100).toFixed(1)
    : '0.0';

  // Per-strategy stats
  const strategyStats = getDb().prepare(`
    SELECT strategy,
      COUNT(*) as trades,
      SUM(CASE WHEN pnl > 0 AND status != 'OPEN' THEN 1 ELSE 0 END) as wins,
      COALESCE(SUM(CASE WHEN status != 'OPEN' THEN pnl ELSE 0 END), 0) as pnl
    FROM trades
    GROUP BY strategy
  `).all();

  stats.byStrategy = {};
  for (const row of strategyStats) {
    stats.byStrategy[row.strategy] = {
      trades: row.trades,
      wins: row.wins,
      pnl: row.pnl,
      winRate: row.trades > 0 ? (row.wins / row.trades * 100).toFixed(1) : '0.0',
    };
  }

  return stats;
}

// ─── Portfolio Snapshot Operations ───────────────────────────────────────────

export function saveSnapshot(snapshot) {
  getDb().prepare(`
    INSERT INTO portfolio_snapshots (timestamp, cash, equity, unrealized_pnl, realized_pnl, positions_json)
    VALUES (@timestamp, @cash, @equity, @unrealizedPnl, @realizedPnl, @positionsJson)
  `).run(snapshot);
}

export function getLatestSnapshot() {
  return getDb().prepare('SELECT * FROM portfolio_snapshots ORDER BY timestamp DESC LIMIT 1').get();
}

export function getSnapshotHistory(limit = 1440) {
  return getDb().prepare('SELECT * FROM portfolio_snapshots ORDER BY timestamp DESC LIMIT ?').all(limit);
}

// ─── Candle Operations ──────────────────────────────────────────────────────

export function saveCandle(candle) {
  getDb().prepare(`
    INSERT OR REPLACE INTO candles (symbol, timestamp, open, high, low, close, volume, interval)
    VALUES (@symbol, @timestamp, @open, @high, @low, @close, @volume, @interval)
  `).run(candle);
}

export function saveCandles(candles) {
  const stmt = getDb().prepare(`
    INSERT OR REPLACE INTO candles (symbol, timestamp, open, high, low, close, volume, interval)
    VALUES (@symbol, @timestamp, @open, @high, @low, @close, @volume, @interval)
  `);

  const insertMany = getDb().transaction((items) => {
    for (const c of items) stmt.run(c);
  });

  insertMany(candles);
}

export function getCandles(symbol, { interval = '1m', limit = 200, since } = {}) {
  if (since) {
    return getDb().prepare(
      'SELECT * FROM candles WHERE symbol = ? AND interval = ? AND timestamp >= ? ORDER BY timestamp ASC LIMIT ?'
    ).all(symbol, interval, since, limit);
  }
  return getDb().prepare(
    'SELECT * FROM candles WHERE symbol = ? AND interval = ? ORDER BY timestamp DESC LIMIT ?'
  ).all(symbol, interval, limit).reverse();
}

export function getLatestCandle(symbol, interval = '1m') {
  return getDb().prepare(
    'SELECT * FROM candles WHERE symbol = ? AND interval = ? ORDER BY timestamp DESC LIMIT 1'
  ).get(symbol, interval);
}

// ─── Cleanup ────────────────────────────────────────────────────────────────

export function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}
