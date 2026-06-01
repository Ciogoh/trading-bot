// Trading Strategies — RSI, Moving Average Crossover, MACD
// Each strategy analyzes candle history and returns a signal.

import { rsi as calcRsi, ema, macd as calcMacd, lastValue, lastTwoValues } from './indicators.js';

/**
 * @typedef {Object} Signal
 * @property {'BUY'|'SELL'|'HOLD'} action
 * @property {number} confidence - 0 to 1
 * @property {string} reason - Human-readable explanation
 * @property {Object} indicators - Current indicator values for display
 */

/**
 * @typedef {Object} Candle
 * @property {number} open
 * @property {number} high
 * @property {number} low
 * @property {number} close
 * @property {number} volume
 * @property {number} timestamp
 */

// ─── RSI Strategy (Mean Reversion) ──────────────────────────────────────────

export class RsiStrategy {
  constructor(config = {}) {
    this.id = 'rsi';
    this.name = 'RSI';
    this.description = 'Mean reversion — buys oversold, sells overbought';
    this.enabled = config.enabled !== false;
    this.period = config.period || 14;
    this.overbought = config.overbought || 70;
    this.oversold = config.oversold || 30;
    this.stats = { trades: 0, wins: 0, pnl: 0 };
  }

  /**
   * Analyze candle history and return a trading signal
   * @param {Candle[]} candles - Array of OHLCV candles (oldest first)
   * @returns {Signal}
   */
  analyze(candles) {
    if (!this.enabled || candles.length < this.period + 2) {
      return { action: 'HOLD', confidence: 0, reason: 'Insufficient data', indicators: {} };
    }

    const closes = candles.map(c => c.close);
    const rsiValues = calcRsi(closes, this.period);

    const pair = lastTwoValues(rsiValues);
    if (!pair) {
      return { action: 'HOLD', confidence: 0, reason: 'RSI not ready', indicators: {} };
    }

    const [prevRsi, currRsi] = pair;
    const indicators = { rsi: Math.round(currRsi * 100) / 100 };

    // Buy: RSI crosses back above oversold level (was oversold, now recovering)
    if (currRsi > this.oversold && prevRsi <= this.oversold) {
      const confidence = Math.min(1, (this.oversold - prevRsi + 5) / 20);
      return {
        action: 'BUY',
        confidence: Math.max(0.3, confidence),
        reason: `RSI crossed above ${this.oversold} (${currRsi.toFixed(1)} from ${prevRsi.toFixed(1)})`,
        indicators,
      };
    }

    // Sell: RSI crosses back below overbought level (was overbought, now declining)
    if (currRsi < this.overbought && prevRsi >= this.overbought) {
      const confidence = Math.min(1, (prevRsi - this.overbought + 5) / 20);
      return {
        action: 'SELL',
        confidence: Math.max(0.3, confidence),
        reason: `RSI crossed below ${this.overbought} (${currRsi.toFixed(1)} from ${prevRsi.toFixed(1)})`,
        indicators,
      };
    }

    // Hold with context
    let reason = 'RSI neutral';
    if (currRsi < this.oversold) reason = `RSI oversold at ${currRsi.toFixed(1)} — waiting for recovery`;
    else if (currRsi > this.overbought) reason = `RSI overbought at ${currRsi.toFixed(1)} — waiting for pullback`;

    return { action: 'HOLD', confidence: 0, reason, indicators };
  }

  getConfig() {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      enabled: this.enabled,
      params: {
        period: this.period,
        overbought: this.overbought,
        oversold: this.oversold,
      },
      stats: { ...this.stats, winRate: this.stats.trades > 0 ? (this.stats.wins / this.stats.trades * 100).toFixed(1) : '0.0' },
    };
  }
}

// ─── Moving Average Crossover Strategy (Trend Following) ────────────────────

export class MaCrossoverStrategy {
  constructor(config = {}) {
    this.id = 'ma_crossover';
    this.name = 'MA Crossover';
    this.description = 'Trend following — Golden Cross / Death Cross';
    this.enabled = config.enabled !== false;
    this.fastPeriod = config.fastPeriod || 9;
    this.slowPeriod = config.slowPeriod || 21;
    this.stats = { trades: 0, wins: 0, pnl: 0 };
  }

  /**
   * @param {Candle[]} candles
   * @returns {Signal}
   */
  analyze(candles) {
    if (!this.enabled || candles.length < this.slowPeriod + 2) {
      return { action: 'HOLD', confidence: 0, reason: 'Insufficient data', indicators: {} };
    }

    const closes = candles.map(c => c.close);
    const fastEma = ema(closes, this.fastPeriod);
    const slowEma = ema(closes, this.slowPeriod);

    const fastPair = lastTwoValues(fastEma);
    const slowPair = lastTwoValues(slowEma);

    if (!fastPair || !slowPair) {
      return { action: 'HOLD', confidence: 0, reason: 'MAs not ready', indicators: {} };
    }

    const [prevFast, currFast] = fastPair;
    const [prevSlow, currSlow] = slowPair;

    const indicators = {
      fastEma: Math.round(currFast * 100) / 100,
      slowEma: Math.round(currSlow * 100) / 100,
      spread: Math.round((currFast - currSlow) * 100) / 100,
    };

    // Golden Cross: fast crosses above slow
    if (currFast > currSlow && prevFast <= prevSlow) {
      const spreadPct = Math.abs(currFast - currSlow) / currSlow;
      const confidence = Math.min(1, Math.max(0.3, spreadPct * 100));
      return {
        action: 'BUY',
        confidence,
        reason: `Golden Cross: EMA${this.fastPeriod} (${currFast.toFixed(2)}) crossed above EMA${this.slowPeriod} (${currSlow.toFixed(2)})`,
        indicators,
      };
    }

    // Death Cross: fast crosses below slow
    if (currFast < currSlow && prevFast >= prevSlow) {
      const spreadPct = Math.abs(currFast - currSlow) / currSlow;
      const confidence = Math.min(1, Math.max(0.3, spreadPct * 100));
      return {
        action: 'SELL',
        confidence,
        reason: `Death Cross: EMA${this.fastPeriod} (${currFast.toFixed(2)}) crossed below EMA${this.slowPeriod} (${currSlow.toFixed(2)})`,
        indicators,
      };
    }

    const trend = currFast > currSlow ? 'bullish' : 'bearish';
    return {
      action: 'HOLD',
      confidence: 0,
      reason: `Trend ${trend}: EMA${this.fastPeriod}=${currFast.toFixed(2)}, EMA${this.slowPeriod}=${currSlow.toFixed(2)}`,
      indicators,
    };
  }

  getConfig() {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      enabled: this.enabled,
      params: {
        fastPeriod: this.fastPeriod,
        slowPeriod: this.slowPeriod,
      },
      stats: { ...this.stats, winRate: this.stats.trades > 0 ? (this.stats.wins / this.stats.trades * 100).toFixed(1) : '0.0' },
    };
  }
}

// ─── MACD Strategy (Trend + Momentum) ───────────────────────────────────────

export class MacdStrategy {
  constructor(config = {}) {
    this.id = 'macd';
    this.name = 'MACD';
    this.description = 'Trend + momentum confirmation';
    this.enabled = config.enabled !== false;
    this.fastPeriod = config.fastPeriod || 12;
    this.slowPeriod = config.slowPeriod || 26;
    this.signalPeriod = config.signalPeriod || 9;
    this.stats = { trades: 0, wins: 0, pnl: 0 };
  }

  /**
   * @param {Candle[]} candles
   * @returns {Signal}
   */
  analyze(candles) {
    if (!this.enabled || candles.length < this.slowPeriod + this.signalPeriod + 2) {
      return { action: 'HOLD', confidence: 0, reason: 'Insufficient data', indicators: {} };
    }

    const closes = candles.map(c => c.close);
    const { macdLine, signalLine, histogram } = calcMacd(
      closes, this.fastPeriod, this.slowPeriod, this.signalPeriod
    );

    const macdPair = lastTwoValues(macdLine);
    const signalPair = lastTwoValues(signalLine);
    const histPair = lastTwoValues(histogram);

    if (!macdPair || !signalPair || !histPair) {
      return { action: 'HOLD', confidence: 0, reason: 'MACD not ready', indicators: {} };
    }

    const [prevMacd, currMacd] = macdPair;
    const [prevSignal, currSignal] = signalPair;
    const [prevHist, currHist] = histPair;

    const indicators = {
      macd: Math.round(currMacd * 100) / 100,
      signal: Math.round(currSignal * 100) / 100,
      histogram: Math.round(currHist * 100) / 100,
    };

    // Bullish crossover: MACD crosses above signal
    if (currMacd > currSignal && prevMacd <= prevSignal) {
      // Stronger signal if histogram is growing
      const histGrowth = Math.abs(currHist) > Math.abs(prevHist);
      const confidence = histGrowth ? 0.7 : 0.5;
      return {
        action: 'BUY',
        confidence,
        reason: `MACD bullish crossover: MACD (${currMacd.toFixed(4)}) crossed above Signal (${currSignal.toFixed(4)})`,
        indicators,
      };
    }

    // Bearish crossover: MACD crosses below signal
    if (currMacd < currSignal && prevMacd >= prevSignal) {
      const histGrowth = Math.abs(currHist) > Math.abs(prevHist);
      const confidence = histGrowth ? 0.7 : 0.5;
      return {
        action: 'SELL',
        confidence,
        reason: `MACD bearish crossover: MACD (${currMacd.toFixed(4)}) crossed below Signal (${currSignal.toFixed(4)})`,
        indicators,
      };
    }

    const momentum = currHist > 0 ? 'bullish' : 'bearish';
    return {
      action: 'HOLD',
      confidence: 0,
      reason: `MACD ${momentum} momentum: histogram=${currHist.toFixed(4)}`,
      indicators,
    };
  }

  getConfig() {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      enabled: this.enabled,
      params: {
        fastPeriod: this.fastPeriod,
        slowPeriod: this.slowPeriod,
        signalPeriod: this.signalPeriod,
      },
      stats: { ...this.stats, winRate: this.stats.trades > 0 ? (this.stats.wins / this.stats.trades * 100).toFixed(1) : '0.0' },
    };
  }
}

/**
 * Create all strategy instances with default config
 */
export function createStrategies(config = {}) {
  return [
    new RsiStrategy(config.rsi),
    new MaCrossoverStrategy(config.maCrossover),
    new MacdStrategy(config.macd),
  ];
}
