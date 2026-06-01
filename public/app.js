/* ═══════════════════════════════════════════════════
   PaperTrader — Dashboard Client
   ═══════════════════════════════════════════════════ */

// ──────────────────────────────────────────────
// Utility Functions
// ──────────────────────────────────────────────

function formatCurrency(num) {
  if (num == null || isNaN(num)) return '$0.00';
  const abs = Math.abs(num);
  const formatted = abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return num < 0 ? `-$${formatted}` : `$${formatted}`;
}

function formatPercent(num) {
  if (num == null || isNaN(num)) return '0.00%';
  const sign = num > 0 ? '+' : '';
  return `${sign}${num.toFixed(2)}%`;
}

function formatNumber(num, decimals = 2) {
  if (num == null || isNaN(num)) return '0';
  return Number(num).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function timeAgo(date) {
  const d = typeof date === 'string' ? new Date(date) : date;
  const seconds = Math.floor((Date.now() - d.getTime()) / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatDuration(ms) {
  if (!ms || ms <= 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function formatDateShort(date) {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function animateValue(element, start, end, duration = 600) {
  const startTime = performance.now();
  const diff = end - start;
  if (Math.abs(diff) < 0.005) {
    element.textContent = formatCurrency(end);
    return;
  }

  function tick(now) {
    const elapsed = now - startTime;
    const progress = Math.min(elapsed / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3); // easeOutCubic
    const current = start + diff * eased;
    element.textContent = formatCurrency(current);
    if (progress < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function pnlClass(val) {
  if (val > 0) return 'profit';
  if (val < 0) return 'loss';
  return '';
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ──────────────────────────────────────────────
// State
// ──────────────────────────────────────────────

const state = {
  portfolio: { equity: 0, cash: 0, initialEquity: 10000, positions: [] },
  stats: { totalPnl: 0, totalPnlPct: 0, winRate: 0, totalTrades: 0 },
  strategies: [],
  trades: [],
  tradesMeta: { page: 1, totalPages: 1, limit: 20 },
  prices: {},
  equityHistory: [],
  currentSymbol: 'BTC/USDT',
  currentTimeframe: '1m',
  sortColumn: null,
  sortAsc: true,
  filters: { symbol: '', strategy: '', outcome: '' },
};

// Previous values for animated transitions
const prevValues = { equity: 0, cash: 0, pnl: 0 };

// ──────────────────────────────────────────────
// DOM References
// ──────────────────────────────────────────────

const dom = {
  statusBadge: document.getElementById('status-badge'),
  clock: document.getElementById('live-clock'),
  equity: document.getElementById('total-equity'),
  cash: document.getElementById('available-cash'),
  pnl: document.getElementById('total-pnl'),
  pnlPct: document.getElementById('total-pnl-pct'),
  cashPct: document.getElementById('cash-pct'),
  winRateValue: document.getElementById('win-rate-value'),
  winRateCircle: document.getElementById('win-rate-circle'),
  sparkline: document.getElementById('equity-sparkline'),
  symbolSelect: document.getElementById('symbol-select'),
  tfGroup: document.getElementById('timeframe-group'),
  positionsBody: document.getElementById('positions-body'),
  strategiesContainer: document.getElementById('strategies-container'),
  activityFeed: document.getElementById('activity-feed'),
  historyBody: document.getElementById('history-body'),
  filterSymbol: document.getElementById('filter-symbol'),
  filterStrategy: document.getElementById('filter-strategy'),
  filterOutcome: document.getElementById('filter-outcome'),
  pagePrev: document.getElementById('page-prev'),
  pageNext: document.getElementById('page-next'),
  pageInfo: document.getElementById('page-info'),
  toastContainer: document.getElementById('toast-container'),
};

// ──────────────────────────────────────────────
// Live Clock
// ──────────────────────────────────────────────

function updateClock() {
  const now = new Date();
  dom.clock.textContent = now.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  }) + ' ' + now.toLocaleTimeString('en-US', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}
updateClock();
setInterval(updateClock, 1000);

// ──────────────────────────────────────────────
// Sparkline
// ──────────────────────────────────────────────

function drawSparkline(canvas, data) {
  if (!data || data.length < 2) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;

  const last = data[data.length - 1];
  const first = data[0];
  const color = last >= first ? getComputedStyle(document.documentElement).getPropertyValue('--profit').trim()
                              : getComputedStyle(document.documentElement).getPropertyValue('--loss').trim();

  ctx.beginPath();
  for (let i = 0; i < data.length; i++) {
    const x = (i / (data.length - 1)) * w;
    const y = h - ((data[i] - min) / range) * (h - 4) - 2;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

// ──────────────────────────────────────────────
// Win Rate Ring
// ──────────────────────────────────────────────

function updateWinRateRing(pct) {
  const circumference = 2 * Math.PI * 16; // r=16
  const offset = circumference - (pct / 100) * circumference;
  dom.winRateCircle.style.strokeDashoffset = offset;
}

// ──────────────────────────────────────────────
// Portfolio Cards
// ──────────────────────────────────────────────

function updatePortfolioCards() {
  const { equity, cash } = state.portfolio;
  const { totalPnl, totalPnlPct, winRate } = state.stats;

  animateValue(dom.equity, prevValues.equity, equity);
  animateValue(dom.cash, prevValues.cash, cash);
  animateValue(dom.pnl, prevValues.pnl, totalPnl);

  prevValues.equity = equity;
  prevValues.cash = cash;
  prevValues.pnl = totalPnl;

  dom.pnl.className = `summary-card__value ${pnlClass(totalPnl)}`;
  dom.pnlPct.textContent = formatPercent(totalPnlPct);
  dom.pnlPct.className = `summary-card__sub ${pnlClass(totalPnlPct)}`;

  const cashPct = equity > 0 ? ((cash / equity) * 100).toFixed(0) : 0;
  dom.cashPct.textContent = `${cashPct}% of equity`;

  dom.winRateValue.textContent = `${winRate.toFixed(1)}%`;
  updateWinRateRing(winRate);

  // Update sparkline
  state.equityHistory.push(equity);
  if (state.equityHistory.length > 30) state.equityHistory.shift();
  drawSparkline(dom.sparkline, state.equityHistory);
}

// ──────────────────────────────────────────────
// TradingView Chart
// ──────────────────────────────────────────────

let chart = null;
let candleSeries = null;
let volumeSeries = null;
let sma9Series = null;
let sma21Series = null;

function initChart() {
  const container = document.getElementById('chart-container');
  chart = LightweightCharts.createChart(container, {
    width: container.clientWidth,
    height: container.clientHeight,
    layout: {
      background: { type: 'solid', color: 'transparent' },
      textColor: '#8b8fb0',
      fontFamily: "'Inter', system-ui, sans-serif",
      fontSize: 11,
    },
    grid: {
      vertLines: { color: 'rgba(255,255,255,0.03)' },
      horzLines: { color: 'rgba(255,255,255,0.03)' },
    },
    crosshair: {
      mode: LightweightCharts.CrosshairMode.Normal,
      vertLine: { color: 'rgba(0,212,255,0.3)', width: 1, style: 2 },
      horzLine: { color: 'rgba(0,212,255,0.3)', width: 1, style: 2 },
    },
    rightPriceScale: {
      borderColor: 'rgba(255,255,255,0.06)',
      scaleMargins: { top: 0.1, bottom: 0.25 },
    },
    timeScale: {
      borderColor: 'rgba(255,255,255,0.06)',
      timeVisible: true,
      secondsVisible: false,
    },
    handleScroll: { vertTouchDrag: false },
  });

  candleSeries = chart.addCandlestickSeries({
    upColor: '#00e676',
    downColor: '#ff5252',
    borderUpColor: '#00e676',
    borderDownColor: '#ff5252',
    wickUpColor: '#00e67688',
    wickDownColor: '#ff525288',
  });

  volumeSeries = chart.addHistogramSeries({
    priceFormat: { type: 'volume' },
    priceScaleId: 'volume',
  });
  chart.priceScale('volume').applyOptions({
    scaleMargins: { top: 0.82, bottom: 0 },
  });

  sma9Series = chart.addLineSeries({
    color: '#00d4ff',
    lineWidth: 1,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
  });

  sma21Series = chart.addLineSeries({
    color: '#7c4dff',
    lineWidth: 1,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
  });

  // Responsive resize
  const ro = new ResizeObserver(entries => {
    for (const entry of entries) {
      const { width, height } = entry.contentRect;
      chart.applyOptions({ width, height });
    }
  });
  ro.observe(container);
}

function calculateSMA(data, period) {
  const result = [];
  for (let i = period - 1; i < data.length; i++) {
    let sum = 0;
    for (let j = 0; j < period; j++) {
      sum += data[i - j].close;
    }
    result.push({ time: data[i].time, value: sum / period });
  }
  return result;
}

function setChartData(candles) {
  if (!candles || !candles.length) return;

  const candleData = candles.map(c => ({
    time: c.time,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
  }));

  const volumeData = candles.map(c => ({
    time: c.time,
    value: c.volume || 0,
    color: c.close >= c.open ? 'rgba(0,230,118,0.15)' : 'rgba(255,82,82,0.15)',
  }));

  candleSeries.setData(candleData);
  volumeSeries.setData(volumeData);
  sma9Series.setData(calculateSMA(candleData, 9));
  sma21Series.setData(calculateSMA(candleData, 21));

  chart.timeScale().fitContent();
}

function updateChartWithTick(priceData) {
  if (!candleSeries || priceData.symbol !== state.currentSymbol) return;

  const tick = {
    time: priceData.time,
    open: priceData.open,
    high: priceData.high,
    low: priceData.low,
    close: priceData.close,
  };

  candleSeries.update(tick);

  volumeSeries.update({
    time: priceData.time,
    value: priceData.volume || 0,
    color: priceData.close >= priceData.open ? 'rgba(0,230,118,0.15)' : 'rgba(255,82,82,0.15)',
  });
}

// ──────────────────────────────────────────────
// Active Positions
// ──────────────────────────────────────────────

function renderPositions() {
  const positions = state.portfolio.positions || [];
  if (!positions.length) {
    dom.positionsBody.innerHTML = '<tr class="empty-row"><td colspan="10">No active positions</td></tr>';
    return;
  }

  dom.positionsBody.innerHTML = positions.map(pos => {
    const currentPrice = state.prices[pos.symbol] || pos.currentPrice || pos.entryPrice;
    const qty = pos.quantity || 0;
    const unrealizedPnl = (currentPrice - pos.entryPrice) * qty * (pos.side === 'SHORT' ? -1 : 1);
    const entryTs = pos.entryTime || pos.openedAt;
    const duration = entryTs ? formatDuration(Date.now() - new Date(entryTs).getTime()) : '—';

    return `<tr>
      <td><strong>${escapeHtml(pos.symbol)}</strong></td>
      <td><span class="side-badge ${pos.side === 'SHORT' ? 'short' : 'long'}">${pos.side || 'LONG'}</span></td>
      <td>${formatCurrency(pos.entryPrice)}</td>
      <td>${formatCurrency(currentPrice)}</td>
      <td>${formatNumber(qty, 4)}</td>
      <td class="${pnlClass(unrealizedPnl)}">${formatCurrency(unrealizedPnl)}</td>
      <td>${pos.stopLoss ? formatCurrency(pos.stopLoss) : '—'}</td>
      <td>${pos.takeProfit ? formatCurrency(pos.takeProfit) : '—'}</td>
      <td>${duration}</td>
      <td><button class="btn btn--close" data-close-symbol="${escapeHtml(pos.symbol)}">Close</button></td>
    </tr>`;
  }).join('');
}

dom.positionsBody.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-close-symbol]');
  if (!btn) return;
  const symbol = btn.dataset.closeSymbol;
  btn.disabled = true;
  btn.textContent = '…';
  try {
    const res = await fetch(`/api/positions/${encodeURIComponent(symbol)}/close`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed to close position');
    showToast('Position closed', `${symbol} position has been closed.`, 'info');
  } catch (err) {
    showToast('Error', err.message, 'loss');
    btn.disabled = false;
    btn.textContent = 'Close';
  }
});

// ──────────────────────────────────────────────
// Strategy Cards
// ──────────────────────────────────────────────

function renderStrategies() {
  const strategies = state.strategies;
  if (!strategies.length) {
    dom.strategiesContainer.innerHTML = '<div class="card" data-animate><p style="color:var(--text-muted);font-size:.78rem;text-align:center;padding:1rem 0;">No strategies loaded</p></div>';
    return;
  }

  dom.strategiesContainer.innerHTML = strategies.map(strat => {
    const signalClass = (strat.signal || 'hold').toLowerCase();
    const pnlCls = pnlClass(strat.pnl || 0);

    let metricsHtml = '';
    if (strat.metrics) {
      for (const [key, value] of Object.entries(strat.metrics)) {
        metricsHtml += `
          <div class="strategy-card__row">
            <span class="strategy-card__metric-label">${escapeHtml(key)}</span>
            <span class="strategy-card__metric-value">${typeof value === 'number' ? formatNumber(value, 2) : escapeHtml(String(value))}</span>
          </div>`;
      }
    }

    return `
      <div class="card strategy-card" data-animate data-strategy-id="${strat.id}">
        <div class="strategy-card__header">
          <span class="strategy-card__name">${escapeHtml(strat.name)}</span>
          <label class="toggle">
            <input type="checkbox" ${strat.enabled ? 'checked' : ''} data-toggle-strategy="${strat.id}">
            <span class="toggle__track"></span>
          </label>
        </div>
        <div class="strategy-card__body">
          <div class="strategy-card__row">
            <span class="strategy-card__metric-label">Signal</span>
            <span class="signal-badge ${signalClass}">${(strat.signal || 'HOLD').toUpperCase()}</span>
          </div>
          ${metricsHtml}
          <div class="strategy-card__row">
            <span class="strategy-card__metric-label">Trades</span>
            <span class="strategy-card__metric-value">${strat.trades ?? 0}</span>
          </div>
          <div class="strategy-card__row">
            <span class="strategy-card__metric-label">Win Rate</span>
            <span class="strategy-card__metric-value">${strat.winRate != null ? strat.winRate.toFixed(1) + '%' : '—'}</span>
          </div>
          <div class="strategy-card__row">
            <span class="strategy-card__metric-label">P&L</span>
            <span class="strategy-card__metric-value ${pnlCls}">${formatCurrency(strat.pnl || 0)}</span>
          </div>
        </div>
      </div>`;
  }).join('');
}

dom.strategiesContainer.addEventListener('change', async (e) => {
  const toggle = e.target.closest('[data-toggle-strategy]');
  if (!toggle) return;
  const id = toggle.dataset.toggleStrategy;
  try {
    const res = await fetch(`/api/strategies/${id}/toggle`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed to toggle strategy');
  } catch (err) {
    showToast('Error', err.message, 'loss');
    toggle.checked = !toggle.checked;
  }
});

// ──────────────────────────────────────────────
// Activity Feed
// ──────────────────────────────────────────────

let activityCount = 0;

function addActivityItem(data) {
  const feed = dom.activityFeed;
  // Remove empty placeholder
  const empty = feed.querySelector('.activity-empty');
  if (empty) empty.remove();

  const type = data.side === 'BUY' ? 'buy' : data.side === 'SELL' ? 'sell' : 'info';
  const icon = type === 'buy' ? '↗' : type === 'sell' ? '↘' : 'ℹ';

  const item = document.createElement('div');
  item.className = 'activity-item';
  item.innerHTML = `
    <div class="activity-item__icon ${type}">${icon}</div>
    <div class="activity-item__content">
      <div class="activity-item__msg">${escapeHtml(data.message || `${data.side} ${data.symbol} @ ${formatCurrency(data.price)}`)}</div>
      <div class="activity-item__time">${timeAgo(data.timestamp || new Date())}</div>
    </div>`;

  feed.prepend(item);
  activityCount++;

  // Cap at 50
  while (activityCount > 50) {
    const last = feed.lastElementChild;
    if (last) { feed.removeChild(last); activityCount--; }
    else break;
  }
}

// ──────────────────────────────────────────────
// Trade History
// ──────────────────────────────────────────────

function renderTradeHistory() {
  let trades = [...state.trades];

  // Client-side filtering
  const { symbol, strategy, outcome } = state.filters;
  if (symbol) trades = trades.filter(t => t.symbol === symbol);
  if (strategy) trades = trades.filter(t => t.strategy === strategy);
  if (outcome === 'win') trades = trades.filter(t => (t.pnl || 0) > 0);
  else if (outcome === 'loss') trades = trades.filter(t => (t.pnl || 0) <= 0);

  // Client-side sorting
  if (state.sortColumn) {
    trades.sort((a, b) => {
      let va = a[state.sortColumn], vb = b[state.sortColumn];
      if (state.sortColumn === 'date') {
        va = new Date(va || 0).getTime(); vb = new Date(vb || 0).getTime();
      }
      if (typeof va === 'string') va = va.toLowerCase();
      if (typeof vb === 'string') vb = vb.toLowerCase();
      if (va < vb) return state.sortAsc ? -1 : 1;
      if (va > vb) return state.sortAsc ? 1 : -1;
      return 0;
    });
  }

  if (!trades.length) {
    dom.historyBody.innerHTML = '<tr class="empty-row"><td colspan="11">No trade history</td></tr>';
    updatePagination();
    return;
  }

  dom.historyBody.innerHTML = trades.map(t => {
    const pnlCls = pnlClass(t.pnl || 0);
    const statusCls = (t.status || 'closed').toLowerCase();
    const statusLabel = t.status === 'Stopped Out' ? 'stopped' : statusCls;
    const duration = t.duration ? formatDuration(t.duration) : '—';

    return `<tr>
      <td>${t.date ? formatDateShort(t.date) : '—'}</td>
      <td><strong>${escapeHtml(t.symbol || '')}</strong></td>
      <td>${escapeHtml(t.strategy || '')}</td>
      <td><span class="side-badge ${(t.side || '').toLowerCase() === 'short' ? 'short' : 'long'}">${t.side || ''}</span></td>
      <td>${formatCurrency(t.entryPrice)}</td>
      <td>${t.exitPrice != null ? formatCurrency(t.exitPrice) : '—'}</td>
      <td>${formatNumber(t.quantity, 4)}</td>
      <td class="${pnlCls}">${formatCurrency(t.pnl)}</td>
      <td class="${pnlCls}">${t.pnlPct != null ? formatPercent(t.pnlPct) : '—'}</td>
      <td>${duration}</td>
      <td><span class="status-tag ${statusLabel}">${escapeHtml(t.status || 'Closed')}</span></td>
    </tr>`;
  }).join('');

  updatePagination();
}

function updatePagination() {
  const { page, totalPages } = state.tradesMeta;
  dom.pageInfo.textContent = `Page ${page} of ${totalPages || 1}`;
  dom.pagePrev.disabled = page <= 1;
  dom.pageNext.disabled = page >= totalPages;
}

// Sort on header click
document.getElementById('history-table').querySelector('thead').addEventListener('click', (e) => {
  const th = e.target.closest('th[data-sort]');
  if (!th) return;
  const col = th.dataset.sort;
  if (state.sortColumn === col) {
    state.sortAsc = !state.sortAsc;
  } else {
    state.sortColumn = col;
    state.sortAsc = true;
  }
  renderTradeHistory();
});

// Filters
dom.filterSymbol.addEventListener('change', () => { state.filters.symbol = dom.filterSymbol.value; renderTradeHistory(); });
dom.filterStrategy.addEventListener('change', () => { state.filters.strategy = dom.filterStrategy.value; renderTradeHistory(); });
dom.filterOutcome.addEventListener('change', () => { state.filters.outcome = dom.filterOutcome.value; renderTradeHistory(); });

// Pagination
dom.pagePrev.addEventListener('click', () => {
  if (state.tradesMeta.page > 1) {
    state.tradesMeta.page--;
    fetchTrades();
  }
});

dom.pageNext.addEventListener('click', () => {
  if (state.tradesMeta.page < state.tradesMeta.totalPages) {
    state.tradesMeta.page++;
    fetchTrades();
  }
});

// ──────────────────────────────────────────────
// Toast Notifications
// ──────────────────────────────────────────────

function showToast(title, message, type = 'info') {
  const toast = document.createElement('div');
  const typeClass = type === 'profit' ? 'toast--profit' : type === 'loss' ? 'toast--loss' : 'toast--info';
  const icon = type === 'profit' ? '✓' : type === 'loss' ? '✗' : '→';

  toast.className = `toast ${typeClass}`;
  toast.innerHTML = `
    <span class="toast__icon">${icon}</span>
    <div class="toast__body">
      <div class="toast__title">${escapeHtml(title)}</div>
      <div class="toast__msg">${escapeHtml(message)}</div>
    </div>`;

  dom.toastContainer.appendChild(toast);

  // Auto-dismiss after 5s
  setTimeout(() => {
    toast.classList.add('removing');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
  }, 5000);
}

// ──────────────────────────────────────────────
// SSE Connection
// ──────────────────────────────────────────────

let eventSource = null;
let reconnectDelay = 1000;
const MAX_RECONNECT_DELAY = 30000;

function setStatus(status) {
  dom.statusBadge.className = `status-badge ${status}`;
  const textEl = dom.statusBadge.querySelector('.status-text');
  const labels = { running: 'Running', paused: 'Paused', disconnected: 'Disconnected', connecting: 'Connecting…' };
  textEl.textContent = labels[status] || status;
}

function connectSSE() {
  setStatus('connecting');

  eventSource = new EventSource('/api/events');

  eventSource.onopen = () => {
    reconnectDelay = 1000;
    setStatus('running');
  };

  // All SSE events come as generic `data:` messages with a `type` field in the JSON.
  // We dispatch based on the `type` field here.
  eventSource.onmessage = (e) => {
    try {
      const data = JSON.parse(e.data);
      switch (data.type) {
        case 'price_update': {
          state.prices[data.symbol] = data.close || data.price;
          updateChartWithTick(data);
          renderPositions();
          break;
        }
        case 'trade_executed': {
          addActivityItem(data);
          const pnl = data.pnl || 0;
          const toastType = data.action === 'OPEN' ? 'info' : pnl >= 0 ? 'profit' : 'loss';
          const msg = data.action === 'OPEN'
            ? `Opened ${data.side} ${data.symbol} × ${formatNumber(data.quantity, 4)} @ ${formatCurrency(data.price)}`
            : `Closed ${data.symbol} — P&L: ${formatCurrency(pnl)}`;
          showToast(data.action === 'OPEN' ? 'New Position' : 'Position Closed', msg, toastType);
          fetchPortfolio();
          fetchTrades();
          fetchStats();
          break;
        }
        case 'portfolio_update': {
          Object.assign(state.portfolio, data);
          updatePortfolioCards();
          renderPositions();
          break;
        }
        case 'position_update': {
          if (data.positions) state.portfolio.positions = data.positions;
          renderPositions();
          break;
        }
        case 'strategy_signal': {
          const stratId = data.strategy || data.id;
          const strat = state.strategies.find(s => s.id === stratId);
          if (strat) {
            strat.signal = data.action || data.signal || 'HOLD';
            if (data.indicators) strat.metrics = data.indicators;
            else if (data.metrics) strat.metrics = data.metrics;
            renderStrategies();
          }
          break;
        }
        case 'status_change': {
          setStatus(data.status || 'running');
          break;
        }
        case 'strategy_update': {
          fetchStrategies();
          break;
        }
        case 'connected': {
          setStatus('running');
          break;
        }
      }
    } catch { /* ignore parse errors */ }
  };

  eventSource.onerror = () => {
    eventSource.close();
    setStatus('disconnected');
    // Exponential backoff reconnect
    setTimeout(() => {
      reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY);
      connectSSE();
    }, reconnectDelay);
  };
}

// ──────────────────────────────────────────────
// API Fetchers
// ──────────────────────────────────────────────

async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchPortfolio() {
  try {
    const data = await fetchJSON('/api/portfolio');
    state.portfolio = {
      equity: data.equity ?? data.totalEquity ?? 0,
      cash: data.cash ?? data.availableCash ?? 0,
      initialEquity: data.initialEquity ?? state.portfolio.initialEquity,
      positions: data.positions ?? [],
    };
    updatePortfolioCards();
    renderPositions();
  } catch {
    // Silently handle — will retry via SSE
  }
}

async function fetchStats() {
  try {
    const data = await fetchJSON('/api/trades/stats');
    state.stats = {
      totalPnl: data.totalPnl ?? data.total_pnl ?? 0,
      totalPnlPct: data.totalPnlPct ?? data.total_pnl_pct ?? 0,
      winRate: data.winRate ?? data.win_rate ?? 0,
      totalTrades: data.totalTrades ?? data.total_trades ?? 0,
    };
    updatePortfolioCards();
  } catch {
    // Silently handle
  }
}

async function fetchCandles() {
  try {
    const symbol = state.currentSymbol.replace('/', '');
    const data = await fetchJSON(`/api/candles/${symbol}?interval=${state.currentTimeframe}&limit=200`);
    const candles = Array.isArray(data) ? data : data.candles || [];
    setChartData(candles);
  } catch {
    // Silently handle
  }
}

async function fetchStrategies() {
  try {
    const data = await fetchJSON('/api/strategies');
    state.strategies = Array.isArray(data) ? data : data.strategies || [];
    renderStrategies();
  } catch {
    // Provide default strategies for display
    state.strategies = [
      { id: 'rsi', name: 'RSI', enabled: true, signal: 'HOLD', metrics: { 'RSI(14)': 0 }, trades: 0, winRate: 0, pnl: 0 },
      { id: 'ma_crossover', name: 'MA Crossover', enabled: true, signal: 'HOLD', metrics: { 'SMA 9': 0, 'SMA 21': 0 }, trades: 0, winRate: 0, pnl: 0 },
      { id: 'macd', name: 'MACD', enabled: false, signal: 'HOLD', metrics: { 'MACD': 0, 'Signal': 0 }, trades: 0, winRate: 0, pnl: 0 },
    ];
    renderStrategies();
  }
}

async function fetchTrades() {
  try {
    const { page, limit } = state.tradesMeta;
    const data = await fetchJSON(`/api/trades?page=${page}&limit=${limit}`);
    state.trades = Array.isArray(data) ? data : data.trades || [];
    state.tradesMeta.totalPages = data.totalPages ?? data.total_pages ?? Math.max(1, Math.ceil((data.total || state.trades.length) / limit));
    state.tradesMeta.page = data.page ?? page;
    renderTradeHistory();
  } catch {
    renderTradeHistory();
  }
}

// ──────────────────────────────────────────────
// Symbol & Timeframe Switching
// ──────────────────────────────────────────────

dom.symbolSelect.addEventListener('change', () => {
  state.currentSymbol = dom.symbolSelect.value;
  fetchCandles();
});

dom.tfGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('.btn--tf');
  if (!btn) return;
  dom.tfGroup.querySelectorAll('.btn--tf').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  state.currentTimeframe = btn.dataset.tf;
  fetchCandles();
});

// ──────────────────────────────────────────────
// Initialization
// ──────────────────────────────────────────────

function init() {
  initChart();
  connectSSE();
  fetchPortfolio();
  fetchStats();
  fetchCandles();
  fetchStrategies();
  fetchTrades();
}

// Wait for LightweightCharts to be available
if (typeof LightweightCharts !== 'undefined') {
  init();
} else {
  // Fallback: wait for the script to load
  window.addEventListener('load', () => {
    if (typeof LightweightCharts !== 'undefined') {
      init();
    } else {
      // Chart library not loaded — init everything else anyway
      connectSSE();
      fetchPortfolio();
      fetchStats();
      fetchStrategies();
      fetchTrades();
    }
  });
}
