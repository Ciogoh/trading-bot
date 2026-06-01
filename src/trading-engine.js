// Trading Engine — Core orchestrator that ties data feed, strategies, portfolio, and risk management together

import { EventEmitter } from 'events';
import { BinanceDataFeed } from './data-feed.js';
import { createStrategies } from './strategies.js';
import { atr } from './indicators.js';
import * as db from './database.js';

const STARTING_BALANCE = 10000; // $10,000 USDT
const MAX_CANDLE_HISTORY = 300; // Keep 300 candles per symbol in memory

// ─── Risk Management Config ────────────────────────────────────────────────

const RISK_CONFIG = {
  riskPerTrade: 0.015,        // Risk 1.5% of equity per trade
  stopLossPercent: 0.02,      // 2% stop loss
  takeProfitRatio: 2.0,       // 1:2 risk-reward
  trailingStopPercent: 0.03,  // 3% trailing stop
  maxPositions: 5,            // Max 5 simultaneous positions
  maxSinglePosition: 0.20,    // Max 20% of portfolio in one position
  dailyLossLimit: 0.03,       // 3% daily loss limit
  maxDrawdown: 0.10,          // 10% max drawdown kill switch
  maxTradesPerDay: 100,       // Prevent overtrading (increased for testing)
};

export class TradingEngine extends EventEmitter {
  constructor() {
    super();

    // Initialize database
    db.getDb();

    // Initialize data feed
    this.dataFeed = new BinanceDataFeed();

    // Initialize strategies
    this.strategies = createStrategies();

    // Portfolio state
    this.portfolio = {
      cash: STARTING_BALANCE,
      positions: new Map(),     // symbol -> position object
      equity: STARTING_BALANCE,
      unrealizedPnl: 0,
      realizedPnl: 0,
      peakEquity: STARTING_BALANCE,
      startingEquity: STARTING_BALANCE,
      dailyStartEquity: STARTING_BALANCE,
      tradesToday: 0,
      lastResetDate: new Date().toDateString(),
    };

    // Candle history per symbol (in-memory for strategy calculations)
    this.candleHistory = new Map();

    // Load persisted state
    this._loadState();

    // Status
    this.status = 'stopped'; // 'running', 'paused', 'stopped', 'halted'
    this.connectedAt = null;

    this._setupEventHandlers();
  }

  // ─── Lifecycle ──────────────────────────────────────────────────────────

  async start() {
    console.log('\n╔══════════════════════════════════════════════╗');
    console.log('║          📈 Paper Trading Bot v1.0           ║');
    console.log('║       Hypothetical • No Real Money           ║');
    console.log('╚══════════════════════════════════════════════╝\n');

    console.log(`[Engine] Starting balance: $${this.portfolio.cash.toFixed(2)} USDT`);
    console.log(`[Engine] Strategies: ${this.strategies.map(s => s.name).join(', ')}`);
    console.log(`[Engine] Symbols: ${this.dataFeed.symbols.map(s => s.toUpperCase()).join(', ')}`);
    console.log('');

    this.status = 'running';
    this.emit('status_change', { status: this.status });

    // Seed historical candles for each symbol
    await this._seedHistoricalData();

    // Start live data feed
    this.dataFeed.start();

    // Start periodic tasks
    this._startPeriodicTasks();
  }

  stop() {
    console.log('[Engine] Stopping...');
    this.status = 'stopped';
    this.dataFeed.stop();
    clearInterval(this._snapshotInterval);
    clearInterval(this._trailingStopInterval);
    this.emit('status_change', { status: this.status });
  }

  pause() {
    this.status = 'paused';
    console.log('[Engine] Paused — data feed continues but no trades will execute');
    this.emit('status_change', { status: this.status });
  }

  resume() {
    if (this.status === 'halted') {
      console.log('[Engine] Cannot resume — safety halt active. Restart the bot to clear.');
      return;
    }
    this.status = 'running';
    console.log('[Engine] Resumed');
    this.emit('status_change', { status: this.status });
  }

  // ─── Event Handlers ────────────────────────────────────────────────────

  _setupEventHandlers() {
    this.dataFeed.on('connected', () => {
      this.connectedAt = Date.now();
      console.log('[Engine] Data feed connected');
    });

    this.dataFeed.on('disconnected', () => {
      console.log('[Engine] Data feed disconnected');
    });

    this.dataFeed.on('candle_close', (candle) => {
      this._onCandleClose(candle);
    });

    this.dataFeed.on('price_update', (update) => {
      this._onPriceUpdate(update);
    });

    this.dataFeed.on('error', (err) => {
      console.error('[Engine] Data feed error:', err);
    });
  }

  _onCandleClose(candle) {
    const { symbol } = candle;

    // Store candle in database
    db.saveCandle({
      symbol,
      timestamp: candle.timestamp,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      interval: candle.interval || '1m',
    });

    // Update in-memory candle history
    if (!this.candleHistory.has(symbol)) {
      this.candleHistory.set(symbol, []);
    }
    const history = this.candleHistory.get(symbol);
    history.push({
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      timestamp: candle.timestamp,
    });

    // Trim history
    if (history.length > MAX_CANDLE_HISTORY) {
      history.splice(0, history.length - MAX_CANDLE_HISTORY);
    }

    // Run strategies
    if (this.status === 'running') {
      this._evaluateStrategies(symbol, history);
    }

    // Check stop-loss and take-profit for existing positions
    this._checkExitConditions(symbol, candle.close);
  }

  _onPriceUpdate(update) {
    // Update unrealized P&L for open positions
    const pos = this.portfolio.positions.get(update.symbol);
    if (pos) {
      const oldPnl = pos.unrealizedPnl;
      pos.currentPrice = update.price;
      pos.unrealizedPnl = (update.price - pos.entryPrice) * pos.quantity;
      pos.unrealizedPnlPercent = ((update.price - pos.entryPrice) / pos.entryPrice) * 100;

      // Update trailing stop high-water mark
      if (update.price > pos.highestPrice) {
        pos.highestPrice = update.price;
        pos.trailingStop = update.price * (1 - RISK_CONFIG.trailingStopPercent);
      }
    }

    // Recalculate portfolio equity
    this._updateEquity();

    // Emit for dashboard (throttled to avoid flooding)
    this.emit('price_update', update);
  }

  // ─── Strategy Evaluation ────────────────────────────────────────────────

  _evaluateStrategies(symbol, candles) {
    for (const strategy of this.strategies) {
      if (!strategy.enabled) continue;

      const signal = strategy.analyze(candles);

      // Emit signal for dashboard
      this.emit('strategy_signal', {
        strategy: strategy.id,
        symbol,
        ...signal,
        timestamp: Date.now(),
      });

      if (signal.action === 'HOLD') continue;

      // Process the signal
      if (signal.action === 'BUY') {
        this._handleBuySignal(symbol, strategy, signal, candles);
      } else if (signal.action === 'SELL') {
        this._handleSellSignal(symbol, strategy, signal);
      }
    }
  }

  _handleBuySignal(symbol, strategy, signal, candles) {
    // Don't open if we already have a position in this symbol from this strategy
    const existingPos = this.portfolio.positions.get(symbol);
    if (existingPos && existingPos.strategy === strategy.id) {
      return;
    }

    // Risk checks
    const safetyCheck = this._checkSafety();
    if (safetyCheck !== 'OK') {
      console.log(`[Engine] Trade blocked by safety check: ${safetyCheck}`);
      return;
    }

    // Check max positions
    if (this.portfolio.positions.size >= RISK_CONFIG.maxPositions) {
      return;
    }

    // Skip if already have position in this symbol (any strategy)
    if (this.portfolio.positions.has(symbol)) {
      return;
    }

    const price = this.dataFeed.getPrice(symbol);
    if (!price) return;

    // Calculate position size
    const stopLossPrice = price * (1 - RISK_CONFIG.stopLossPercent);
    const positionSize = this._calculatePositionSize(price, stopLossPrice);

    if (positionSize <= 0) return;

    const cost = positionSize * price;
    if (cost > this.portfolio.cash) return;

    // Check single position limit
    if (cost / this.portfolio.equity > RISK_CONFIG.maxSinglePosition) return;

    // Execute paper trade
    const takeProfitPrice = price + (price - stopLossPrice) * RISK_CONFIG.takeProfitRatio;

    const trade = {
      symbol,
      side: 'BUY',
      strategy: strategy.id,
      quantity: positionSize,
      entryPrice: price,
      stopLoss: stopLossPrice,
      takeProfit: takeProfitPrice,
      entryTime: new Date().toISOString(),
      reason: signal.reason,
    };

    const tradeId = db.insertTrade(trade);

    // Update portfolio
    this.portfolio.cash -= cost;
    this.portfolio.positions.set(symbol, {
      tradeId,
      symbol,
      strategy: strategy.id,
      quantity: positionSize,
      entryPrice: price,
      currentPrice: price,
      stopLoss: stopLossPrice,
      takeProfit: takeProfitPrice,
      trailingStop: price * (1 - RISK_CONFIG.trailingStopPercent),
      highestPrice: price,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      entryTime: trade.entryTime,
    });

    this.portfolio.tradesToday++;
    this._updateEquity();

    const tradeEvent = {
      type: 'trade_executed',
      tradeId,
      ...trade,
      equity: this.portfolio.equity,
    };

    console.log(`[Trade] 🟢 BUY ${positionSize.toFixed(6)} ${symbol} @ $${price.toFixed(2)} | Strategy: ${strategy.name} | ${signal.reason}`);
    console.log(`        Stop: $${stopLossPrice.toFixed(2)} | Target: $${takeProfitPrice.toFixed(2)} | Cost: $${cost.toFixed(2)}`);

    this.emit('trade_executed', tradeEvent);
    this.emit('portfolio_update', this.getPortfolioState());
  }

  _handleSellSignal(symbol, strategy, signal) {
    const pos = this.portfolio.positions.get(symbol);
    if (!pos || pos.strategy !== strategy.id) return;

    this._closePosition(symbol, 'CLOSED', `Strategy signal: ${signal.reason}`);
  }

  // ─── Position Management ────────────────────────────────────────────────

  _checkExitConditions(symbol, currentPrice) {
    const pos = this.portfolio.positions.get(symbol);
    if (!pos) return;

    // Stop loss
    if (currentPrice <= pos.stopLoss) {
      this._closePosition(symbol, 'STOPPED_OUT', `Stop loss hit at $${currentPrice.toFixed(2)}`);
      return;
    }

    // Take profit
    if (currentPrice >= pos.takeProfit) {
      this._closePosition(symbol, 'TAKE_PROFIT', `Take profit hit at $${currentPrice.toFixed(2)}`);
      return;
    }

    // Trailing stop
    if (currentPrice <= pos.trailingStop && currentPrice > pos.entryPrice) {
      this._closePosition(symbol, 'CLOSED', `Trailing stop hit at $${currentPrice.toFixed(2)}`);
    }
  }

  _closePosition(symbol, status, exitReason) {
    const pos = this.portfolio.positions.get(symbol);
    if (!pos) return;

    const exitPrice = this.dataFeed.getPrice(symbol) || pos.currentPrice;
    const pnl = (exitPrice - pos.entryPrice) * pos.quantity;
    const pnlPercent = ((exitPrice - pos.entryPrice) / pos.entryPrice) * 100;
    const proceeds = pos.quantity * exitPrice;

    // Update database
    db.closeTrade(pos.tradeId, {
      exitPrice,
      status,
      pnl,
      pnlPercent,
      exitTime: new Date().toISOString(),
      exitReason,
    });

    // Update portfolio
    this.portfolio.cash += proceeds;
    this.portfolio.realizedPnl += pnl;
    this.portfolio.positions.delete(symbol);

    // Update strategy stats
    const strategy = this.strategies.find(s => s.id === pos.strategy);
    if (strategy) {
      strategy.stats.trades++;
      strategy.stats.pnl += pnl;
      if (pnl > 0) strategy.stats.wins++;
    }

    this._updateEquity();

    const icon = pnl >= 0 ? '🟢' : '🔴';
    console.log(`[Trade] ${icon} CLOSE ${pos.quantity.toFixed(6)} ${symbol} @ $${exitPrice.toFixed(2)} | P&L: $${pnl.toFixed(2)} (${pnlPercent.toFixed(2)}%) | ${exitReason}`);

    this.emit('trade_executed', {
      type: 'trade_closed',
      tradeId: pos.tradeId,
      symbol,
      side: 'SELL',
      strategy: pos.strategy,
      quantity: pos.quantity,
      entryPrice: pos.entryPrice,
      exitPrice,
      pnl,
      pnlPercent,
      status,
      exitReason,
      equity: this.portfolio.equity,
    });

    this.emit('portfolio_update', this.getPortfolioState());
  }

  closePositionById(symbol) {
    if (!this.portfolio.positions.has(symbol)) return false;
    this._closePosition(symbol, 'CLOSED', 'Manual close from dashboard');
    return true;
  }

  // ─── Position Sizing ────────────────────────────────────────────────────

  _calculatePositionSize(entryPrice, stopLossPrice) {
    const dollarRisk = this.portfolio.equity * RISK_CONFIG.riskPerTrade;
    const riskPerUnit = Math.abs(entryPrice - stopLossPrice);
    if (riskPerUnit === 0) return 0;

    let quantity = dollarRisk / riskPerUnit;

    // Cap at max single position
    const maxCost = this.portfolio.equity * RISK_CONFIG.maxSinglePosition;
    const maxQuantity = maxCost / entryPrice;
    quantity = Math.min(quantity, maxQuantity);

    // Also cap at available cash
    const cashQuantity = this.portfolio.cash / entryPrice;
    quantity = Math.min(quantity, cashQuantity * 0.95); // Keep 5% cash buffer

    return quantity;
  }

  // ─── Safety Checks ──────────────────────────────────────────────────────

  _checkSafety() {
    // Reset daily counter if new day
    const today = new Date().toDateString();
    if (this.portfolio.lastResetDate !== today) {
      this.portfolio.lastResetDate = today;
      this.portfolio.tradesToday = 0;
      this.portfolio.dailyStartEquity = this.portfolio.equity;
    }

    // Daily loss limit
    const dailyPnl = (this.portfolio.equity - this.portfolio.dailyStartEquity) / this.portfolio.dailyStartEquity;
    if (dailyPnl <= -RISK_CONFIG.dailyLossLimit) {
      this.status = 'halted';
      this.emit('status_change', { status: 'halted', reason: 'Daily loss limit reached' });
      console.log(`[Safety] ⚠️ HALT: Daily loss limit of ${(RISK_CONFIG.dailyLossLimit * 100).toFixed(1)}% reached`);
      return 'DAILY_LOSS_LIMIT';
    }

    // Max drawdown
    const drawdown = (this.portfolio.peakEquity - this.portfolio.equity) / this.portfolio.peakEquity;
    if (drawdown >= RISK_CONFIG.maxDrawdown) {
      this.status = 'halted';
      this.emit('status_change', { status: 'halted', reason: 'Max drawdown reached' });
      console.log(`[Safety] 🛑 KILL SWITCH: Max drawdown of ${(RISK_CONFIG.maxDrawdown * 100).toFixed(1)}% reached`);
      return 'MAX_DRAWDOWN';
    }

    // Max trades per day
    if (this.portfolio.tradesToday >= RISK_CONFIG.maxTradesPerDay) {
      return 'MAX_TRADES_PER_DAY';
    }

    return 'OK';
  }

  // ─── Portfolio Helpers ──────────────────────────────────────────────────

  _updateEquity() {
    let unrealizedPnl = 0;
    for (const pos of this.portfolio.positions.values()) {
      unrealizedPnl += pos.unrealizedPnl;
    }

    this.portfolio.unrealizedPnl = unrealizedPnl;

    const positionsValue = Array.from(this.portfolio.positions.values())
      .reduce((sum, p) => sum + (p.currentPrice * p.quantity), 0);

    this.portfolio.equity = this.portfolio.cash + positionsValue;

    // Update peak equity
    if (this.portfolio.equity > this.portfolio.peakEquity) {
      this.portfolio.peakEquity = this.portfolio.equity;
    }
  }

  getPortfolioState() {
    const positions = [];
    for (const [symbol, pos] of this.portfolio.positions) {
      positions.push({
        symbol,
        strategy: pos.strategy,
        quantity: pos.quantity,
        entryPrice: pos.entryPrice,
        currentPrice: pos.currentPrice,
        stopLoss: pos.stopLoss,
        takeProfit: pos.takeProfit,
        unrealizedPnl: pos.unrealizedPnl,
        unrealizedPnlPercent: pos.unrealizedPnlPercent,
        entryTime: pos.entryTime,
        tradeId: pos.tradeId,
      });
    }

    return {
      cash: this.portfolio.cash,
      equity: this.portfolio.equity,
      unrealizedPnl: this.portfolio.unrealizedPnl,
      realizedPnl: this.portfolio.realizedPnl,
      totalPnl: this.portfolio.realizedPnl + this.portfolio.unrealizedPnl,
      totalPnlPercent: ((this.portfolio.equity - this.portfolio.startingEquity) / this.portfolio.startingEquity) * 100,
      positions,
      positionCount: positions.length,
      peakEquity: this.portfolio.peakEquity,
      drawdown: ((this.portfolio.peakEquity - this.portfolio.equity) / this.portfolio.peakEquity) * 100,
      startingEquity: this.portfolio.startingEquity,
      status: this.status,
      connected: this.dataFeed.isConnected(),
      prices: this.dataFeed.getAllPrices(),
    };
  }

  getStrategies() {
    return this.strategies.map(s => {
      const config = s.getConfig();
      // Load persisted stats from DB
      const dbStats = db.getTradeStats();
      if (dbStats.byStrategy[s.id]) {
        config.stats = {
          ...dbStats.byStrategy[s.id],
          winRate: dbStats.byStrategy[s.id].winRate,
        };
      }
      return config;
    });
  }

  toggleStrategy(strategyId) {
    const strategy = this.strategies.find(s => s.id === strategyId);
    if (!strategy) return null;
    strategy.enabled = !strategy.enabled;
    console.log(`[Engine] Strategy ${strategy.name} ${strategy.enabled ? 'enabled' : 'disabled'}`);
    return strategy.getConfig();
  }

  // ─── Historical Data Seeding ────────────────────────────────────────────

  async _seedHistoricalData() {
    console.log('[Engine] Fetching historical candle data...');

    for (const symbol of this.dataFeed.symbols) {
      const upperSymbol = symbol.toUpperCase();
      try {
        const candles = await this.dataFeed.fetchHistoricalCandles(upperSymbol, '1m', 250);
        if (candles.length > 0) {
          // Store in database
          db.saveCandles(candles);

          // Store in memory for strategy calculations
          this.candleHistory.set(upperSymbol, candles.map(c => ({
            open: c.open, high: c.high, low: c.low,
            close: c.close, volume: c.volume, timestamp: c.timestamp,
          })));

          console.log(`[Engine] ✓ Loaded ${candles.length} historical candles for ${upperSymbol}`);
        }
      } catch (err) {
        console.error(`[Engine] Failed to seed ${upperSymbol}:`, err.message);
      }

      // Small delay between requests to respect rate limits
      await new Promise(r => setTimeout(r, 200));
    }

    console.log('[Engine] Historical data seeding complete\n');
  }

  // ─── Periodic Tasks ─────────────────────────────────────────────────────

  _startPeriodicTasks() {
    // Save portfolio snapshot every minute
    this._snapshotInterval = setInterval(() => {
      this._saveSnapshot();
    }, 60000);

    // Check trailing stops every 5 seconds
    this._trailingStopInterval = setInterval(() => {
      for (const [symbol, pos] of this.portfolio.positions) {
        const price = this.dataFeed.getPrice(symbol);
        if (price) {
          this._checkExitConditions(symbol, price);
        }
      }
    }, 5000);
  }

  _saveSnapshot() {
    const state = this.getPortfolioState();
    db.saveSnapshot({
      timestamp: new Date().toISOString(),
      cash: state.cash,
      equity: state.equity,
      unrealizedPnl: state.unrealizedPnl,
      realizedPnl: state.realizedPnl,
      positionsJson: JSON.stringify(state.positions),
    });
  }

  // ─── State Persistence ──────────────────────────────────────────────────

  _loadState() {
    // Restore portfolio from latest snapshot
    const snapshot = db.getLatestSnapshot();
    if (snapshot) {
      this.portfolio.cash = snapshot.cash;
      this.portfolio.equity = snapshot.equity;
      this.portfolio.realizedPnl = snapshot.realized_pnl;

      // Restore open positions from trades table
      const openTrades = db.getOpenTrades();
      for (const trade of openTrades) {
        this.portfolio.positions.set(trade.symbol, {
          tradeId: trade.id,
          symbol: trade.symbol,
          strategy: trade.strategy,
          quantity: trade.quantity,
          entryPrice: trade.entry_price,
          currentPrice: trade.entry_price, // Will be updated when prices stream in
          stopLoss: trade.stop_loss,
          takeProfit: trade.take_profit,
          trailingStop: trade.entry_price * (1 - RISK_CONFIG.trailingStopPercent),
          highestPrice: trade.entry_price,
          unrealizedPnl: 0,
          unrealizedPnlPercent: 0,
          entryTime: trade.entry_time,
        });
      }

      // Restore peak equity
      const stats = db.getTradeStats();
      this.portfolio.peakEquity = Math.max(this.portfolio.equity, STARTING_BALANCE);

      if (openTrades.length > 0) {
        console.log(`[Engine] Restored ${openTrades.length} open position(s) from database`);
      }
      console.log(`[Engine] Restored portfolio: $${this.portfolio.equity.toFixed(2)} equity, $${this.portfolio.realizedPnl.toFixed(2)} realized P&L`);
    }

    // Restore strategy stats from DB
    const stats = db.getTradeStats();
    for (const strategy of this.strategies) {
      if (stats.byStrategy[strategy.id]) {
        strategy.stats = {
          trades: stats.byStrategy[strategy.id].trades,
          wins: stats.byStrategy[strategy.id].wins,
          pnl: stats.byStrategy[strategy.id].pnl,
        };
      }
    }
  }
}
