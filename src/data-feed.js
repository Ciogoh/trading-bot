// Data Feed — Binance WebSocket client for real-time crypto price data
// Connects to public streams (no API key required)

import WebSocket from 'ws';
import { EventEmitter } from 'events';

const BINANCE_WS_BASE = 'wss://stream.binance.com:9443/ws';
const BINANCE_REST_BASE = 'https://api.binance.com/api/v3';

/**
 * Binance data feed — connects to kline (candlestick) streams
 * Emits events:
 *   'candle_close' — completed candle {symbol, timestamp, open, high, low, close, volume}
 *   'candle_update' — in-progress candle (same shape)
 *   'price_update' — latest price {symbol, price, timestamp}
 *   'connected' — WebSocket connected
 *   'disconnected' — WebSocket disconnected
 *   'error' — error
 */
export class BinanceDataFeed extends EventEmitter {
  constructor(symbols = ['btcusdt', 'ethusdt', 'solusdt', 'bnbusdt', 'xrpusdt'], interval = '1m') {
    super();
    this.symbols = symbols.map(s => s.toLowerCase());
    this.interval = interval;
    this.ws = null;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 50;
    this.reconnectDelay = 1000;
    this.isRunning = false;
    this.prices = {}; // Latest prices per symbol
  }

  /**
   * Start the WebSocket connection
   */
  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this._connect();
  }

  /**
   * Stop the WebSocket connection
   */
  stop() {
    this.isRunning = false;
    if (this.ws) {
      this.ws.close(1000, 'Shutting down');
      this.ws = null;
    }
  }

  /**
   * Fetch historical candles from REST API (for initial data seeding)
   * @param {string} symbol - e.g., 'BTCUSDT'
   * @param {string} interval - e.g., '1m', '5m', '1h'
   * @param {number} limit - Max 1000
   * @returns {Promise<Object[]>} Array of candle objects
   */
  async fetchHistoricalCandles(symbol, interval = '1m', limit = 200) {
    const url = `${BINANCE_REST_BASE}/klines?symbol=${symbol.toUpperCase()}&interval=${interval}&limit=${limit}`;

    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Binance REST API error: ${response.status} ${response.statusText}`);
      }

      const data = await response.json();
      return data.map(k => ({
        symbol: symbol.toUpperCase(),
        timestamp: k[0], // Open time in ms
        open: parseFloat(k[1]),
        high: parseFloat(k[2]),
        low: parseFloat(k[3]),
        close: parseFloat(k[4]),
        volume: parseFloat(k[5]),
        interval,
      }));
    } catch (err) {
      this.emit('error', { type: 'rest', error: err.message, symbol });
      return [];
    }
  }

  /**
   * Fetch current prices for all symbols via REST (fallback/initial load)
   */
  async fetchCurrentPrices() {
    const prices = {};
    for (const symbol of this.symbols) {
      try {
        const url = `${BINANCE_REST_BASE}/ticker/price?symbol=${symbol.toUpperCase()}`;
        const response = await fetch(url);
        if (response.ok) {
          const data = await response.json();
          prices[symbol.toUpperCase()] = parseFloat(data.price);
        }
      } catch { /* ignore individual failures */ }
    }
    this.prices = prices;
    return prices;
  }

  _connect() {
    if (!this.isRunning) return;

    // Build combined stream URL for all symbols
    const streams = this.symbols.map(s => `${s}@kline_${this.interval}`).join('/');
    const url = `${BINANCE_WS_BASE}/${streams}`;

    console.log(`[DataFeed] Connecting to Binance WebSocket...`);
    console.log(`[DataFeed] Symbols: ${this.symbols.map(s => s.toUpperCase()).join(', ')}`);

    this.ws = new WebSocket(url);

    this.ws.on('open', () => {
      console.log('[DataFeed] ✓ Connected to Binance WebSocket');
      this.reconnectAttempts = 0;
      this.reconnectDelay = 1000;
      this.emit('connected');
    });

    this.ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        this._handleMessage(msg);
      } catch (err) {
        this.emit('error', { type: 'parse', error: err.message });
      }
    });

    this.ws.on('close', (code, reason) => {
      console.log(`[DataFeed] WebSocket closed: ${code} ${reason || ''}`);
      this.emit('disconnected', { code, reason: reason?.toString() });
      this._reconnect();
    });

    this.ws.on('error', (err) => {
      console.error(`[DataFeed] WebSocket error: ${err.message}`);
      this.emit('error', { type: 'websocket', error: err.message });
    });

    // Binance requires ping/pong to keep alive
    this._pingInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.ping();
      }
    }, 30000);
  }

  _handleMessage(msg) {
    // Kline/candlestick stream message
    if (msg.e === 'kline') {
      const k = msg.k;
      const symbol = k.s; // e.g., 'BTCUSDT'
      const candle = {
        symbol,
        timestamp: k.t, // Kline open time
        open: parseFloat(k.o),
        high: parseFloat(k.h),
        low: parseFloat(k.l),
        close: parseFloat(k.c),
        volume: parseFloat(k.v),
        interval: k.i,
        isClosed: k.x, // Is this kline closed?
      };

      // Update latest price
      this.prices[symbol] = candle.close;

      // Emit price update for every tick
      this.emit('price_update', {
        symbol,
        price: candle.close,
        timestamp: Date.now(),
      });

      if (k.x) {
        // Candle is closed — this is a completed candle
        this.emit('candle_close', candle);
      } else {
        // Candle is still forming
        this.emit('candle_update', candle);
      }
    }
  }

  _reconnect() {
    if (!this.isRunning) return;

    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error('[DataFeed] Max reconnection attempts reached. Giving up.');
      this.emit('error', { type: 'reconnect', error: 'Max attempts reached' });
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(this.reconnectDelay * Math.pow(1.5, this.reconnectAttempts - 1), 30000);

    console.log(`[DataFeed] Reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})`);

    clearInterval(this._pingInterval);

    setTimeout(() => {
      this._connect();
    }, delay);
  }

  /**
   * Get the latest price for a symbol
   */
  getPrice(symbol) {
    return this.prices[symbol.toUpperCase()] || null;
  }

  /**
   * Get all latest prices
   */
  getAllPrices() {
    return { ...this.prices };
  }

  /**
   * Check if connected
   */
  isConnected() {
    return this.ws && this.ws.readyState === WebSocket.OPEN;
  }
}
