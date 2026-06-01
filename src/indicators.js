// Technical Indicators — Pure functions for all trading calculations
// No external dependencies. All functions take arrays of numbers.

/**
 * Simple Moving Average
 * @param {number[]} data - Array of prices
 * @param {number} period - Lookback period
 * @returns {number[]} SMA values (length = data.length, first `period-1` entries are null)
 */
export function sma(data, period) {
  const result = new Array(data.length).fill(null);
  if (data.length < period) return result;

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += data[i];
  }
  result[period - 1] = sum / period;

  for (let i = period; i < data.length; i++) {
    sum += data[i] - data[i - period];
    result[i] = sum / period;
  }
  return result;
}

/**
 * Exponential Moving Average
 * @param {number[]} data - Array of prices
 * @param {number} period - Lookback period
 * @returns {number[]} EMA values (first `period-1` entries are null)
 */
export function ema(data, period) {
  const result = new Array(data.length).fill(null);
  if (data.length < period) return result;

  const multiplier = 2 / (period + 1);

  // Seed with SMA
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += data[i];
  }
  result[period - 1] = sum / period;

  for (let i = period; i < data.length; i++) {
    result[i] = (data[i] - result[i - 1]) * multiplier + result[i - 1];
  }
  return result;
}

/**
 * Relative Strength Index (Wilder's smoothing)
 * @param {number[]} closes - Close prices
 * @param {number} period - RSI period (default 14)
 * @returns {number[]} RSI values 0-100 (first `period` entries are null)
 */
export function rsi(closes, period = 14) {
  const result = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return result;

  const gains = [];
  const losses = [];

  for (let i = 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    gains.push(change > 0 ? change : 0);
    losses.push(change < 0 ? Math.abs(change) : 0);
  }

  // First average: simple average of first `period` gains/losses
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 0; i < period; i++) {
    avgGain += gains[i];
    avgLoss += losses[i];
  }
  avgGain /= period;
  avgLoss /= period;

  // First RSI value
  if (avgLoss === 0) {
    result[period] = 100;
  } else {
    const rs = avgGain / avgLoss;
    result[period] = 100 - (100 / (1 + rs));
  }

  // Subsequent values using Wilder's smoothing
  for (let i = period; i < gains.length; i++) {
    avgGain = (avgGain * (period - 1) + gains[i]) / period;
    avgLoss = (avgLoss * (period - 1) + losses[i]) / period;

    if (avgLoss === 0) {
      result[i + 1] = 100;
    } else {
      const rs = avgGain / avgLoss;
      result[i + 1] = 100 - (100 / (1 + rs));
    }
  }

  return result;
}

/**
 * MACD (Moving Average Convergence Divergence)
 * @param {number[]} closes - Close prices
 * @param {number} fastPeriod - Fast EMA period (default 12)
 * @param {number} slowPeriod - Slow EMA period (default 26)
 * @param {number} signalPeriod - Signal EMA period (default 9)
 * @returns {{ macdLine: number[], signalLine: number[], histogram: number[] }}
 */
export function macd(closes, fastPeriod = 12, slowPeriod = 26, signalPeriod = 9) {
  const fastEma = ema(closes, fastPeriod);
  const slowEma = ema(closes, slowPeriod);

  // MACD line = fast EMA - slow EMA
  const macdLine = new Array(closes.length).fill(null);
  for (let i = 0; i < closes.length; i++) {
    if (fastEma[i] !== null && slowEma[i] !== null) {
      macdLine[i] = fastEma[i] - slowEma[i];
    }
  }

  // Signal line = EMA of MACD line
  // Find first non-null MACD value
  const macdValues = [];
  const macdStartIdx = macdLine.findIndex(v => v !== null);
  if (macdStartIdx === -1) {
    return {
      macdLine,
      signalLine: new Array(closes.length).fill(null),
      histogram: new Array(closes.length).fill(null),
    };
  }

  for (let i = macdStartIdx; i < closes.length; i++) {
    macdValues.push(macdLine[i]);
  }

  const signalEma = ema(macdValues, signalPeriod);
  const signalLine = new Array(closes.length).fill(null);
  for (let i = 0; i < signalEma.length; i++) {
    signalLine[macdStartIdx + i] = signalEma[i];
  }

  // Histogram = MACD line - Signal line
  const histogram = new Array(closes.length).fill(null);
  for (let i = 0; i < closes.length; i++) {
    if (macdLine[i] !== null && signalLine[i] !== null) {
      histogram[i] = macdLine[i] - signalLine[i];
    }
  }

  return { macdLine, signalLine, histogram };
}

/**
 * Bollinger Bands
 * @param {number[]} closes - Close prices
 * @param {number} period - SMA period (default 20)
 * @param {number} numStd - Number of standard deviations (default 2)
 * @returns {{ middle: number[], upper: number[], lower: number[] }}
 */
export function bollingerBands(closes, period = 20, numStd = 2) {
  const middle = sma(closes, period);
  const upper = new Array(closes.length).fill(null);
  const lower = new Array(closes.length).fill(null);

  for (let i = period - 1; i < closes.length; i++) {
    if (middle[i] === null) continue;

    let sumSqDiff = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = closes[j] - middle[i];
      sumSqDiff += diff * diff;
    }
    const stdDev = Math.sqrt(sumSqDiff / period);

    upper[i] = middle[i] + numStd * stdDev;
    lower[i] = middle[i] - numStd * stdDev;
  }

  return { middle, upper, lower };
}

/**
 * Average True Range — measures volatility
 * @param {number[]} highs - High prices
 * @param {number[]} lows - Low prices
 * @param {number[]} closes - Close prices
 * @param {number} period - ATR period (default 14)
 * @returns {number[]} ATR values
 */
export function atr(highs, lows, closes, period = 14) {
  const result = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return result;

  // Calculate True Range for each bar
  const trueRanges = [highs[0] - lows[0]]; // First bar: just high - low
  for (let i = 1; i < closes.length; i++) {
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    trueRanges.push(tr);
  }

  // First ATR = simple average of first `period` true ranges
  let atrValue = 0;
  for (let i = 0; i < period; i++) {
    atrValue += trueRanges[i];
  }
  atrValue /= period;
  result[period - 1] = atrValue;

  // Subsequent ATR uses Wilder's smoothing
  for (let i = period; i < closes.length; i++) {
    atrValue = (atrValue * (period - 1) + trueRanges[i]) / period;
    result[i] = atrValue;
  }

  return result;
}

/**
 * Get the last non-null value from an indicator array
 */
export function lastValue(arr) {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i] !== null) return arr[i];
  }
  return null;
}

/**
 * Get the last two non-null values (for crossover detection)
 */
export function lastTwoValues(arr) {
  const values = [];
  for (let i = arr.length - 1; i >= 0 && values.length < 2; i--) {
    if (arr[i] !== null) values.unshift(arr[i]);
  }
  return values.length === 2 ? values : null;
}
