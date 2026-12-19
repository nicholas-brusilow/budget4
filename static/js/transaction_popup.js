// Shared transaction breakdown pop-up used by chart pages: a scrollable list
// of the group's transactions beside a pie chart where each wedge represents
// one transaction.

import * as api from './api.js';
import * as charts from './charts.js';

let activePopup = null;

export function closeActivePopup() {
  if (activePopup) activePopup.close();
}

export function openTransactionPopup({ title, subtitle, transactions }) {
  closeActivePopup();

  const total = transactions.reduce((sum, t) => sum + t.amount, 0);
  const colors = charts.palette(transactions.length);
  const labels = transactions.map((t) => `${t.description || 'Transaction'} · ${t.date || ''}`);

  const overlay = document.createElement('div');
  overlay.className = 'bar-pop-overlay';
  overlay.innerHTML = `
    <div class="bar-pop" role="dialog" aria-modal="true" aria-label="${api.esc(title)} transactions">
      <div class="bar-pop-head">
        <div class="bar-pop-title">
          <h3>${api.esc(title)}</h3>
          <span class="hint">${api.esc(subtitle || '')}${subtitle ? ' · ' : ''}${transactions.length} transaction${transactions.length === 1 ? '' : 's'} · ${charts.formatCurrency(total)} total</span>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" data-pop-close aria-label="Close">Close</button>
      </div>
      <div class="bar-pop-body">
        <div class="bar-pop-list">
          <div class="bar-pop-list-head"><span>Transaction</span><span>Amount</span></div>
          <div class="bar-pop-rows">
            ${transactions
              .map((t, i) => {
                const desc = t.description || 'Transaction';
                const metaParts = [api.fmtDate(t.date), t.category].filter(Boolean);
                return `
                  <div class="bar-pop-row">
                    <span class="bar-pop-swatch" style="background:${colors[i]}"></span>
                    <div class="bar-pop-tx">
                      <div class="bar-pop-desc" title="${api.esc(desc)}">${api.esc(desc)}</div>
                      <div class="bar-pop-meta">${api.esc(metaParts.join(' · '))}</div>
                    </div>
                    <div class="bar-pop-amt num">${charts.formatCurrency(t.amount)}</div>
                  </div>`;
              })
              .join('')}
          </div>
        </div>
        <div class="bar-pop-chart-wrap">
          <div class="bar-pop-chart-box"><canvas></canvas></div>
          <div class="bar-pop-note">Each wedge represents one transaction.</div>
        </div>
      </div>
    </div>`;

  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('visible'));

  const canvas = overlay.querySelector('canvas');
  const popupCharts = [];
  if (canvas) {
    const chart = charts.makeDoughnut(canvas, {
      labels,
      values: transactions.map((t) => t.amount),
      colors,
      tooltipTotal: total,
      cutout: '0%',
    });
    if (chart) {
      popupCharts.push(chart);
      chart.options.plugins.legend.display = false;
      chart.options.plugins.tooltip.callbacks.title = (items) => {
        const item = items && items[0];
        return item ? labels[item.dataIndex] : '';
      };
      chart.update();
    }
  }

  const handle = {
    close() {
      document.removeEventListener('keydown', onKey);
      charts.destroyCharts(popupCharts);
      overlay.classList.remove('visible');
      setTimeout(() => overlay.remove(), 150);
      if (activePopup === handle) activePopup = null;
    },
  };
  const onKey = (e) => {
    if (e.key === 'Escape') handle.close();
  };
  activePopup = handle;
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-pop-close]')) handle.close();
  });
}
