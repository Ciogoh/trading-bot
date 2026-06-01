# 🤖 AI Context & Architecture Documentation

This document serves as the primary technical reference for both human developers and LLMs interacting with this codebase. It describes the architecture, data flow, state management, and guidelines for extending the PaperTrader bot.

## 🏗️ System Architecture

The project is a local-only paper trading bot built with Node.js and Vanilla JS. It uses a clean separation of concerns:

### 1. Backend Engine (Node.js)
- **`server.js`**: The Express server. Serves static files, exposes REST API endpoints for historical data/stats, and manages the Server-Sent Events (SSE) stream for real-time frontend updates.
- **`src/trading-engine.js`**: The core orchestrator. Maintains portfolio state, evaluates risk (stop-loss/take-profit), and routes price ticks to strategies.
- **`src/data-feed.js`**: Connects to the public Binance WebSocket to stream real-time 1m klines (candlesticks). No API key is required. Emits `price_update` events.
- **`src/strategies.js`**: Contains the logic for different trading strategies. Evaluates candle history and returns signals (`BUY`, `SELL`, `HOLD`).
- **`src/indicators.js`**: Pure mathematical functions for calculating technical indicators (SMA, EMA, RSI, MACD, Bollinger Bands, ATR).
- **`src/database.js`**: A SQLite persistence layer using `better-sqlite3` in WAL mode. Stores trade history, portfolio snapshots, and up to 1000 historical candles per symbol.

### 2. Frontend Dashboard (Vanilla JS)
- **`public/index.html`**: A single-page dashboard layout.
- **`public/style.css`**: A premium dark-theme design system using CSS variables, glassmorphism, and responsive grid layouts.
- **`public/app.js`**: Client-side logic. Connects to the SSE stream (`/api/events`), renders the TradingView Lightweight Chart, updates portfolio cards dynamically, and handles user interactions (closing positions, toggling strategies).

---

## 🔄 Data & Event Flow

The system operates reactively via event emitters:

1. **Ingestion**: `data-feed.js` receives a WebSocket tick from Binance.
2. **Candle Creation**: It builds a complete OHLCV candle and emits a `price_update` event.
3. **Routing**: `trading-engine.js` listens to `price_update`. It:
   - Updates the live portfolio valuation (unrealized P&L).
   - Checks if any active positions hit their Stop-Loss or Take-Profit.
   - Pushes the new candle to the symbol's history array.
   - Triggers `evaluateStrategies()` for that symbol.
4. **Analysis**: Each active strategy in `strategies.js` runs against the updated candle history and returns a signal.
5. **Execution**: If a `BUY` or `SELL` signal is generated (and risk checks pass), `trading-engine.js` executes a hypothetical trade and persists it via `database.js`.
6. **Broadcasting**: `server.js` listens to engine events (`price_update`, `trade_executed`, `portfolio_update`, `strategy_signal`) and broadcasts them to the frontend via the SSE stream.
7. **Rendering**: `app.js` receives the SSE message, parses the JSON, and updates the DOM/Chart in real-time.

---

## 💾 State Management & Persistence

- **Memory State**: `trading-engine.js` holds the source of truth for the current portfolio (`equity`, `cash`, `positions`).
- **Database State**: SQLite is used for persistence. On startup, `trading-engine.js` hydrates its memory state by reading active positions and historical candles from SQLite.
- **Concurrency**: SQLite is configured in WAL (Write-Ahead Logging) mode (`PRAGMA journal_mode = WAL`) to prevent locking issues during high-frequency price updates.

---

## 🛠️ How to Extend the Bot

### Adding a New Trading Strategy
1. Open `src/strategies.js`.
2. Create a new class that implements the `analyze(candles)` method.
3. Use the functions in `src/indicators.js` to calculate required metrics.
4. Return an object: `{ action: 'BUY'|'SELL'|'HOLD', indicators: {...} }`.
5. Open `src/trading-engine.js` and instantiate your new strategy in the constructor's `this.strategies` array.

### Adding a New Data Source (e.g., Stocks)
Currently, the bot is hardcoded for Binance Crypto. To add stocks:
1. Create a new file (e.g., `src/finnhub-feed.js`) implementing a WebSocket client.
2. Ensure it emits `price_update` events with the same object shape:
   `{ symbol, timestamp, open, high, low, close, volume }`
3. In `server.js` or `trading-engine.js`, instantiate your new feed instead of (or alongside) the Binance feed.
4. Note: Stocks usually require API keys, which you would need to manage via `.env`.

### Adding a New Technical Indicator
1. Open `src/indicators.js`.
2. Add a new pure function. It should accept an array of values (or candles) and return the calculated indicator value.
3. Export the function.

---

## ⚠️ Important Quirks & Conventions for AI

- **Frontend/Backend Key Mismatches**: The SQLite database uses `snake_case` (e.g., `entry_price`), but the frontend expects `camelCase` (e.g., `entryPrice`). The transformation happens in `server.js` via the `transformTrade` function. Always ensure data sent over the API or SSE is mapped to `camelCase`.
- **TradingView Timestamps**: Binance WebSocket uses milliseconds for timestamps, but TradingView Lightweight Charts expects seconds. Transformation happens in `server.js` (`transformCandle`) and in `app.js` for tick updates.
- **SSE Dispatching**: The backend sends generic SSE messages (`data: {...}`). The frontend routes these using a `switch` statement on the `data.type` property inside the `onmessage` handler in `app.js`. Do not use named SSE event listeners on the frontend.
- **Dependencies**: The frontend relies on vanilla CSS/JS without build steps (no Webpack/Vite). Do not introduce React/Vue or complex build pipelines unless explicitly requested.
