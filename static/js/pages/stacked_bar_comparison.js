// Stacked Bar Comparison — horizontal stacked bars compare total income with
// total expenditure. Income is on top; fixed expenditure categories start at
// the left of the expenditure bar and are marked with a grey "Fixed" badge,
// followed by the remaining categories from largest to smallest. Clicking a
// category segment opens its transactions beside a per-transaction pie chart.

import * as api from '../api.js';
import * as store from '../store.js';
import * as charts from '../charts.js';
import { getMeta, toast, excludedNecessities } from '../app.js';
import { openTransactionPopup, closeActivePopup } from '../transaction_popup.js';

const MIN_W = 1180;
const MIN_PLOT_W = 720;
const EDGE_PAD = 28;
const BAR_H = 58;
const TOP_PAD = 52;
const LABEL_FIRST_OFFSET = 24;
const LABEL_ROW_GAP = 30;
const LABEL_H_GAP = 10;
const BOTTOM_PAD = 16;

const FONT_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MONO_STACK = 'ui-monospace, "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace';
const NAME_FONT = `600 12px ${FONT_STACK}`;
const VALUE_FONT = `10.5px ${MONO_STACK}`;
const PILL_FONT = `700 9.5px ${FONT_STACK}`;

const INCOME_CATEGORY = 'Income';
const NON_PAYCHECK_CATEGORY = 'Non-Paycheck Income';
const FIXED_CATEGORIES = ['Property Tax', 'Car Insurance', 'Bills & Utilities'];

const INCOME_COLORS = ['#22c55e', '#14b8a6', '#34d399', '#4ade80', '#059669', '#6ee7b7'];
const FIXED_COLORS = ['#64748b', '#7c8799', '#94a3b8'];
const EXPENSE_COLORS = ['#6c5ce7', '#00d2ff', '#f59e0b', '#a78bfa', '#fb923c', '#facc15', '#f472b6', '#2dd4bf', '#93c5fd', '#c4b5fd'];
const DEFICIT_COLOR = '#ef4444';

let measureCtx = null;

function measureText(text, font) {
  if (!measureCtx) {
    const canvas = document.createElement('canvas');
    measureCtx = canvas.getContext('2d');
  }
  if (!measureCtx) return String(text).length * 6.5;
  measureCtx.font = font;
  return measureCtx.measureText(String(text)).width;
}

function svgEl(tag, attrs = {}, text = null) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    node.setAttribute(k, String(v));
  }
  if (text !== null) node.textContent = text;
  return node;
}

function truncate(value, max) {
  const s = String(value || '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function findCategoryKey(map, wanted) {
  const target = wanted.toLowerCase();
  for (const key of map.keys()) {
    if (String(key).trim().toLowerCase() === target) return key;
  }
  return null;
}

function buildSegments(rows) {
  const incomeMap = new Map();
  const expenseMap = new Map();
  let incomeTotal = 0;
  let expenseTotal = 0;

  for (const row of rows) {
    const amount = Number(row.amount) || 0;
    const category = String(row.category || '').trim();
    if (amount > 0) {
      incomeTotal += amount;
      const key = category || 'Uncategorized Income';
      incomeMap.set(key, (incomeMap.get(key) || 0) + amount);
    } else if (amount < 0) {
      const value = -amount;
      expenseTotal += value;
      const key = category || 'Uncategorized';
      expenseMap.set(key, (expenseMap.get(key) || 0) + value);
    }
  }

  // --- Income stack (left to right) ---------------------------------
  const income = [];
  const usedIncome = new Set();

  const pushIncome = (key, color) => {
    if (!key) return;
    const amount = incomeMap.get(key) || 0;
    if (amount <= 0) return;
    usedIncome.add(key);
    income.push({
      name: key,
      amount,
      color,
      direction: 'income',
      fixed: false,
      pct: incomeTotal > 0 ? (amount / incomeTotal) * 100 : 0,
      pctLabel: 'of total income',
    });
  };

  pushIncome(findCategoryKey(incomeMap, INCOME_CATEGORY), INCOME_COLORS[0]);
  pushIncome(findCategoryKey(incomeMap, NON_PAYCHECK_CATEGORY), INCOME_COLORS[1]);

  // Any other positive-income categories go after Non-Paycheck Income,
  // largest first, before any deficit.
  [...incomeMap.entries()]
    .filter(([key]) => !usedIncome.has(key))
    .sort((a, b) => b[1] - a[1])
    .forEach(([key, amount], i) => {
      income.push({
        name: key,
        amount,
        color: INCOME_COLORS[(i + 2) % INCOME_COLORS.length],
        direction: 'income',
        fixed: false,
        pct: incomeTotal > 0 ? (amount / incomeTotal) * 100 : 0,
        pctLabel: 'of total income',
      });
    });

  const deficit = Math.max(0, expenseTotal - incomeTotal);
  if (deficit > 0) {
    income.push({
      name: 'Deficit',
      amount: deficit,
      color: DEFICIT_COLOR,
      direction: null,
      fixed: false,
      isDeficit: true,
      pct: expenseTotal > 0 ? (deficit / expenseTotal) * 100 : 0,
      pctLabel: 'of total expenditures',
    });
  }

  // --- Expenditure stack (left to right) ----------------------------
  const expense = [];
  const usedExpense = new Set();

  FIXED_CATEGORIES.forEach((wanted, i) => {
    const key = findCategoryKey(expenseMap, wanted);
    if (!key) return;
    const amount = expenseMap.get(key) || 0;
    if (amount <= 0) return;
    usedExpense.add(key);
    expense.push({
      name: key,
      amount,
      color: FIXED_COLORS[i % FIXED_COLORS.length],
      direction: 'expense',
      fixed: true,
      pct: expenseTotal > 0 ? (amount / expenseTotal) * 100 : 0,
      pctLabel: 'of total expenditures',
    });
  });

  [...expenseMap.entries()]
    .filter(([key]) => !usedExpense.has(key))
    .sort((a, b) => b[1] - a[1])
    .forEach(([key, amount], i) => {
      expense.push({
        name: key,
        amount,
        color: EXPENSE_COLORS[i % EXPENSE_COLORS.length],
        direction: 'expense',
        fixed: false,
        pct: expenseTotal > 0 ? (amount / expenseTotal) * 100 : 0,
        pctLabel: 'of total expenditures',
      });
    });

  return { income, expense, incomeTotal, expenseTotal, deficit };
}

function prepareLabel(seg) {
  const name = truncate(seg.name, 32);
  const value = `${charts.formatCurrency(seg.amount)} · ${seg.pct.toFixed(1)}%`;
  const nameW = measureText(name, NAME_FONT);
  const valueW = measureText(value, VALUE_FONT);
  const pillW = seg.fixed ? Math.max(34, Math.ceil(measureText('Fixed', PILL_FONT) + 12)) : 0;
  const nameRowW = nameW + (seg.fixed ? 6 + pillW : 0);
  seg._label = { name, value, nameW, valueW, pillW, width: Math.max(nameRowW, valueW) };
}

function positionSegments(segments, barLeft, scale) {
  let cursor = barLeft;
  for (const seg of segments) {
    const width = Math.max(1.5, seg.amount * scale);
    seg.width = width;
    seg.x = cursor;
    seg.centerX = cursor + width / 2;
    cursor += width;
  }
}

/**
 * Keep every label centred horizontally on its segment. Labels that would
 * overlap horizontally are moved into additional rows below the bar, with a
 * longer vertical leader line from the segment.
 */
function assignLabelRows(segments) {
  if (!segments.length) return 0;
  const sorted = [...segments].sort((a, b) => a.centerX - b.centerX);
  const rowEnds = [];
  for (const seg of sorted) {
    const left = seg.centerX - seg._label.width / 2;
    const right = seg.centerX + seg._label.width / 2;
    let row = 0;
    while (row < rowEnds.length && left < rowEnds[row] + LABEL_H_GAP) row += 1;
    seg.labelRow = row;
    rowEnds[row] = right;
  }
  return rowEnds.length;
}

function labelsBottom(barTop, rows) {
  return barTop + BAR_H + LABEL_FIRST_OFFSET + Math.max(0, rows - 1) * LABEL_ROW_GAP + 13;
}

export async function render(outlet) {
  const meta = getMeta() || {};

  outlet.innerHTML = `
    <div class="toolbar">
      <div class="grow"></div>
      <div class="stats" id="sbc-stats"></div>
    </div>
    <div class="card">
      <div class="card-head">
        <div class="card-title">
          <h2>Stacked Bar Comparison</h2>
          <span class="hint">Income compared with fixed and variable expenditures on the same scale. Grey “Fixed” labels mark inflexible expenditure categories. Click any category segment to inspect its transactions.</span>
        </div>
      </div>
      <div class="flow-scroll" id="sbc-scroll"></div>
    </div>`;

  const statsEl = outlet.querySelector('#sbc-stats');
  const scroll = outlet.querySelector('#sbc-scroll');

  let destroyed = false;
  let loadSeq = 0;
  let rowsCache = [];

  function updateStats(model) {
    const net = model.incomeTotal - model.expenseTotal;
    statsEl.innerHTML =
      `<div class="stat"><span class="stat-label">Income</span><span class="stat-value num pos">${charts.formatCurrency(model.incomeTotal)}</span></div>` +
      `<div class="stat"><span class="stat-label">Expenditure</span><span class="stat-value num neg">${model.expenseTotal > 0 ? '-' : ''}${charts.formatCurrency(model.expenseTotal)}</span></div>` +
      `<div class="stat"><span class="stat-label">${net >= 0 ? 'Net' : 'Deficit'}</span><span class="stat-value num ${net >= 0 ? 'pos' : 'neg'}">${charts.formatCurrency(Math.abs(net))}</span></div>`;
  }

  function showError(message) {
    if (!scroll || !scroll.isConnected) return;
    scroll.innerHTML = `<div class="empty-state"><div class="empty-icon"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z"/></svg></div><h3>Couldn't load data</h3><p>${api.esc(message)}</p><button type="button" class="btn btn-ghost btn-sm" data-retry>Retry</button></div>`;
    const btn = scroll.querySelector('[data-retry]');
    if (btn) btn.addEventListener('click', load);
  }

  function openSegmentTransactions(seg) {
    const rows = Array.isArray(rowsCache) ? rowsCache : [];
    const transactions = rows
      .map((row) => {
        const raw = Number(row.amount) || 0;
        const category = String(row.category || '').trim();
        const groupKey = category || (seg.direction === 'income' ? 'Uncategorized Income' : 'Uncategorized');
        return { ...row, rawAmount: raw, amount: Math.abs(raw), groupKey };
      })
      .filter((row) => {
        if (seg.direction === 'income') return row.rawAmount > 0 && row.groupKey === seg.name;
        return row.rawAmount < 0 && row.groupKey === seg.name;
      })
      .sort((a, b) => b.amount - a.amount || String(b.date).localeCompare(String(a.date)));
    openTransactionPopup({
      title: `Category: ${seg.name}`,
      subtitle: 'Actual transaction amounts',
      transactions,
    });
  }

  function draw() {
    const model = buildSegments(Array.isArray(rowsCache) ? rowsCache : []);
    const { income, expense, incomeTotal, expenseTotal } = model;
    updateStats(model);

    scroll.innerHTML = '';
    const maxTotal = Math.max(incomeTotal, expenseTotal);
    if (!maxTotal || (!income.length && !expense.length)) {
      scroll.innerHTML = `<div class="empty-state"><div class="empty-icon"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 4-7"/></svg></div><p>No income or expenditure in the selected range.</p></div>`;
      return;
    }

    for (const seg of [...income, ...expense]) prepareLabel(seg);

    const maxLabelWidth = Math.max(
      0,
      ...[...income, ...expense].map((seg) => seg._label.width)
    );
    const sidePad = Math.max(EDGE_PAD, Math.ceil(maxLabelWidth / 2) + 20);
    const W = Math.max(MIN_W, MIN_PLOT_W + sidePad * 2);
    const plotW = W - sidePad * 2;
    const barLeft = sidePad;
    const scale = plotW / maxTotal;

    positionSegments(income, barLeft, scale);
    positionSegments(expense, barLeft, scale);
    const incomeRows = assignLabelRows(income);
    const expenseRows = assignLabelRows(expense);

    // Vertical layout: income bar on top, expenditure bar below it.
    const incomeBarTop = TOP_PAD;
    const incomeLabelsBottom = labelsBottom(incomeBarTop, incomeRows);
    const expenseTitleY = incomeLabelsBottom + 28;
    const expenseTotalY = expenseTitleY + 19;
    const expenseBarTop = expenseTotalY + 13;
    const svgH = labelsBottom(expenseBarTop, expenseRows) + BOTTOM_PAD;

    const svg = svgEl('svg', {
      class: 'sbc-svg',
      viewBox: `0 0 ${W} ${svgH}`,
      preserveAspectRatio: 'xMidYMin meet',
      role: 'img',
      'aria-label': 'Horizontal stacked bar comparison of income and expenditures',
    });
    scroll.appendChild(svg);

    // Soft full-width tracks keep the shared scale visible.
    for (const barTop of [incomeBarTop, expenseBarTop]) {
      svg.appendChild(
        svgEl('rect', {
          class: 'sbc-bar-bg',
          x: barLeft,
          y: barTop,
          width: plotW,
          height: BAR_H,
          rx: 7,
        })
      );
    }

    // Bar headers.
    svg.appendChild(
      svgEl('text', { class: 'sbc-head', x: barLeft, y: 20, 'text-anchor': 'start' }, 'Income')
    );
    svg.appendChild(
      svgEl(
        'text',
        { class: 'sbc-head-total pos', x: barLeft, y: 39, 'text-anchor': 'start' },
        charts.formatCurrency(incomeTotal)
      )
    );
    svg.appendChild(
      svgEl(
        'text',
        { class: 'sbc-head', x: barLeft, y: expenseTitleY, 'text-anchor': 'start' },
        'Expenditures'
      )
    );
    svg.appendChild(
      svgEl(
        'text',
        { class: 'sbc-head-total neg', x: barLeft, y: expenseTotalY, 'text-anchor': 'start' },
        charts.formatCurrency(expenseTotal)
      )
    );

    const leaderLayer = svgEl('g');
    const barLayer = svgEl('g');
    const labelLayer = svgEl('g');
    svg.appendChild(leaderLayer);
    svg.appendChild(barLayer);
    svg.appendChild(labelLayer);

    const drawBar = (segments, barTop) => {
      const barBottom = barTop + BAR_H;
      for (const seg of segments) {
        const clickable = !seg.isDeficit;
        const rect = svgEl('rect', {
          class: `sbc-seg${clickable ? ' sbc-clickable' : ''}`,
          x: seg.x,
          y: barTop,
          width: Math.max(1.5, seg.width),
          height: BAR_H,
          fill: seg.color,
          stroke: '#0a0c12',
          'stroke-width': 1.5,
        });
        rect.appendChild(
          svgEl(
            'title',
            {},
            `${seg.name}${seg.fixed ? ' (Fixed)' : ''}: ${charts.formatCurrency(seg.amount)} · ${seg.pct.toFixed(1)}% ${seg.pctLabel}${clickable ? ' · Click to inspect transactions' : ''}`
          )
        );
        if (clickable) {
          rect.addEventListener('click', () => openSegmentTransactions(seg));
        }
        barLayer.appendChild(rect);

        const labelY = barBottom + LABEL_FIRST_OFFSET + seg.labelRow * LABEL_ROW_GAP;

        // Vertical leader line from the segment centre down to its label.
        leaderLayer.appendChild(
          svgEl('line', {
            class: 'sbc-leader',
            x1: seg.centerX,
            y1: barBottom,
            x2: seg.centerX,
            y2: labelY - 13,
          })
        );

        const labels = seg._label;
        const g = svgEl('g', {
          class: 'sbc-label',
          transform: `translate(${seg.centerX} ${labelY})`,
        });

        let nameX = 0;
        let nameAnchor = 'middle';
        if (seg.fixed) {
          const combinedW = labels.nameW + 6 + labels.pillW;
          nameX = -combinedW / 2;
          nameAnchor = 'start';
        }
        g.appendChild(
          svgEl(
            'text',
            { class: 'sbc-name', x: nameX, y: -3, 'text-anchor': nameAnchor },
            labels.name
          )
        );
        g.appendChild(
          svgEl(
            'text',
            { class: 'sbc-value', x: 0, y: 9.5, 'text-anchor': 'middle' },
            labels.value
          )
        );

        if (seg.fixed) {
          const combinedW = labels.nameW + 6 + labels.pillW;
          const pillX = -combinedW / 2 + labels.nameW + 6;
          const pill = svgEl('g');
          pill.appendChild(
            svgEl('rect', {
              class: 'sbc-fixed-bg',
              x: pillX,
              y: -13,
              width: labels.pillW,
              height: 13,
              rx: 6.5,
            })
          );
          pill.appendChild(
            svgEl(
              'text',
              {
                class: 'sbc-fixed-text',
                x: pillX + labels.pillW / 2,
                y: -3.5,
                'text-anchor': 'middle',
              },
              'Fixed'
            )
          );
          pill.appendChild(
            svgEl('title', {}, `${seg.name} is a fixed, inflexible expenditure`)
          );
          g.appendChild(pill);
        }

        labelLayer.appendChild(g);
      }
    };

    drawBar(income, incomeBarTop);
    drawBar(expense, expenseBarTop);
  }

  async function load() {
    const seq = ++loadSeq;
    closeActivePopup();
    const start = store.get(store.KEYS.dateStart) || meta.date_min || api.todayISO();
    const end = store.get(store.KEYS.dateEnd) || api.todayISO();
    try {
      const res = await api.getVisualData({
        date_start: start,
        date_end: end,
        exclude_necessity: excludedNecessities(),
      });
      if (destroyed || seq !== loadSeq) return;
      if (!scroll.isConnected) return;
      rowsCache = Array.isArray(res && res.rows) ? res.rows : [];
      draw();
    } catch (err) {
      if (destroyed || seq !== loadSeq) return;
      const message = err.message || 'Failed to load data';
      showError(message);
      toast(message, 'error');
    }
  }

  await load();

  return function cleanup() {
    destroyed = true;
    closeActivePopup();
  };
}
