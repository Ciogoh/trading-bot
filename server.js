// Server — Express API, SSE real-time stream, and static file serving

import express from 'express';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { TradingEngine } from './src/trading-engine.js';
import * as db from './src/database.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.json());
app.use(express.static(join(__dirname, 'public')));

// ─── Initialize Trading Engine ──────────────────────────────────────────────

const engine = new TradingEngine();

// ─── SSE (Server-Sent Events) ───────────────────────────────────────────────

const sseClients = new Set();

app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  // Send initial connection event
  res.write(`data: ${JSON.stringify({ type: 'connected', timestamp: Date.now() })}\n\n`);

  sseClients.add(res);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

function broadcast(eventType, data) {
  const payload = JSON.stringify({ type: eventType, ...data, timestamp: Date.now() });
  for (const client of sseClients) {
    client.write(`data: ${payload}\n\n`);
  }
}

// Throttle price updates to avoid flooding clients (max 2/sec per symbol)
const lastPriceBroadcast = new Map();
const PRICE_THROTTLE_MS = 500;

// Wire engine events to SSE
engine.on('price_update', (data) => {
  const lastTime = lastPriceBroadcast.get(data.symbol) || 0;
  if (Date.now() - lastTime >= PRICE_THROTTLE_MS) {
    lastPriceBroadcast.set(data.symbol, Date.now());
    broadcast('price_update', data);
  }
});

engine.on('trade_executed', (data) => {
  // Transform for frontend consumption
  const tradeEvent = {
    ...data,
    price: data.entryPrice || data.exitPrice,
    message: data.type === 'trade_closed'
      ? `Closed ${data.symbol} — P&L: ${data.pnl >= 0 ? '+' : ''}$${(data.pnl || 0).toFixed(2)}`
      : `Opened ${data.side} ${data.symbol} @ $${(data.entryPrice || 0).toFixed(2)}`,
    action: data.type === 'trade_closed' ? 'CLOSE' : 'OPEN',
  };
  broadcast('trade_executed', tradeEvent);
});

engine.on('portfolio_update', (data) => broadcast('portfolio_update', data));
engine.on('strategy_signal', (data) => broadcast('strategy_signal', data));
engine.on('status_change', (data) => broadcast('status_change', data));

// Broadcast portfolio state every 5 seconds for dashboard freshness
setInterval(() => {
  broadcast('portfolio_update', engine.getPortfolioState());
}, 5000);

// ─── Helper: Transform snake_case trade rows from SQLite to camelCase ───────

function transformTrade(row) {
  if (!row) return row;
  const entryTime = row.entry_time ? new Date(row.entry_time) : null;
  const exitTime = row.exit_time ? new Date(row.exit_time) : null;
  const duration = entryTime && exitTime ? exitTime.getTime() - entryTime.getTime() : null;

  return {
    id: row.id,
    symbol: row.symbol,
    side: row.side,
    strategy: row.strategy,
    quantity: row.quantity,
    entryPrice: row.entry_price,
    exitPrice: row.exit_price,
    stopLoss: row.stop_loss,
    takeProfit: row.take_profit,
    status: row.status,
    pnl: row.pnl,
    pnlPct: row.pnl_percent,
    date: row.entry_time,
    exitDate: row.exit_time,
    reason: row.reason,
    exitReason: row.exit_reason,
    duration,
  };
}

// ─── Helper: Transform candle rows for TradingView (time in seconds) ────────

function transformCandle(row) {
  return {
    time: Math.floor(row.timestamp / 1000), // Binance ms → TradingView seconds
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
  };
}

// ─── API Routes ─────────────────────────────────────────────────────────────

// Portfolio state
app.get('/api/portfolio', (req, res) => {
  res.json(engine.getPortfolioState());
});

// Trade history with pagination and filters
app.get('/api/trades', (req, res) => {
  const { page = 1, limit = 20, symbol, strategy, status } = req.query;
  const result = db.getTradeHistory({
    page: parseInt(page),
    limit: parseInt(limit),
    symbol: symbol || undefined,
    strategy: strategy || undefined,
    status: status || undefined,
  });

  // Transform trades to camelCase for frontend
  res.json({
    trades: result.trades.map(transformTrade),
    total: result.total,
    page: result.page,
    limit: result.limit,
    totalPages: result.totalPages,
  });
});

// Trade statistics
app.get('/api/trades/stats', (req, res) => {
  const stats = db.getTradeStats();
  // Return with both snake_case and camelCase for compatibility
  res.json({
    totalTrades: stats.totalTrades,
    closedTrades: stats.closedTrades,
    wins: stats.wins,
    losses: stats.losses,
    totalPnl: stats.totalPnl,
    totalPnlPct: ((engine.getPortfolioState().equity - 10000) / 10000) * 100,
    winRate: parseFloat(stats.winRate),
    avgPnlPercent: stats.avgPnlPercent,
    bestTrade: stats.bestTrade,
    worstTrade: stats.worstTrade,
    openPositions: stats.openPositions,
    byStrategy: stats.byStrategy,
  });
});

// Historical candles for charting
app.get('/api/candles/:symbol', (req, res) => {
  const { symbol } = req.params;
  const { interval = '1m', limit = 200, since } = req.query;
  const candles = db.getCandles(symbol.toUpperCase(), {
    interval,
    limit: parseInt(limit),
    since: since ? parseInt(since) : undefined,
  });

  // Transform for TradingView Lightweight Charts
  res.json(candles.map(transformCandle));
});

// Strategy list and config — flatten for frontend consumption
app.get('/api/strategies', (req, res) => {
  const strategies = engine.getStrategies();

  // Get latest signals from engine state
  const latestSignals = {};
  for (const strat of engine.strategies) {
    // Find any candle history to evaluate current signal
    for (const [symbol, candles] of engine.candleHistory) {
      if (candles.length > 0) {
        const signal = strat.analyze(candles);
        if (signal.action !== 'HOLD' || !latestSignals[strat.id]) {
          latestSignals[strat.id] = signal;
        }
      }
    }
  }

  const result = strategies.map(s => ({
    id: s.id,
    name: s.name,
    description: s.description,
    enabled: s.enabled,
    signal: latestSignals[s.id]?.action || 'HOLD',
    metrics: latestSignals[s.id]?.indicators || {},
    trades: s.stats?.trades || 0,
    wins: s.stats?.wins || 0,
    winRate: parseFloat(s.stats?.winRate || '0'),
    pnl: s.stats?.pnl || 0,
    params: s.params,
  }));

  res.json(result);
});

// Toggle strategy enabled/disabled
app.post('/api/strategies/:id/toggle', (req, res) => {
  const result = engine.toggleStrategy(req.params.id);
  if (!result) {
    return res.status(404).json({ error: 'Strategy not found' });
  }
  broadcast('strategy_update', result);
  res.json(result);
});

// Close a position manually — accepts symbol name as the path parameter
app.post('/api/positions/:symbol/close', (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  const success = engine.closePositionById(symbol);
  if (!success) {
    return res.status(404).json({ error: 'No open position for this symbol' });
  }
  res.json({ success: true });
});

// Bot control
app.post('/api/bot/pause', (req, res) => {
  engine.pause();
  res.json({ status: engine.status });
});

app.post('/api/bot/resume', (req, res) => {
  engine.resume();
  res.json({ status: engine.status });
});

app.get('/api/bot/status', (req, res) => {
  res.json({
    status: engine.status,
    connected: engine.dataFeed.isConnected(),
    uptime: engine.connectedAt ? Date.now() - engine.connectedAt : 0,
    symbols: engine.dataFeed.symbols.map(s => s.toUpperCase()),
    prices: engine.dataFeed.getAllPrices(),
  });
});

// Portfolio snapshot history (for equity curve chart)
app.get('/api/snapshots', (req, res) => {
  const { limit = 1440 } = req.query;
  res.json(db.getSnapshotHistory(parseInt(limit)));
});

// ─── Start Server ───────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`\n[Server] Dashboard running at http://localhost:${PORT}\n`);
  engine.start();
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n[Server] Shutting down gracefully...');
  engine.stop();
  db.closeDb();
  process.exit(0);
});

process.on('SIGTERM', () => {
  engine.stop();
  db.closeDb();
  process.exit(0);
});
