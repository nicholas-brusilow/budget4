// Month Spread — fully controls which transactions are spread across monthly
// installments, the number of months, and the day of month they fall on.

import * as api from '../api.js';
import { getMeta, reloadMeta, toast } from '../app.js';

function currency(value) {
  const n = Number(value) || 0;
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function parseMonths(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const n = Number(s);
  if (s === '' || !Number.isInteger(n) || n < 1 || n > 1200) return null;
  return n;
}

function parseDay(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const n = Number(s);
  if (s === '' || !Number.isInteger(n) || n < 1 || n > 31) return null;
  return n;
}

function originalDay(dateISO) {
  const parts = String(dateISO || '').split('-');
  const day = Number(parts[2]);
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : 1;
}

function optionsWithCurrent(names, current) {
  const list = Array.isArray(names) ? [...names] : [];
  if (current && !list.includes(current)) list.unshift(current);
  return list;
}

function selectedOptions(names, current) {
  return (
    `<option value=""></option>` +
    optionsWithCurrent(names, current)
      .map((n) => `<option value="${api.esc(n)}"${n === current ? ' selected' : ''}>${api.esc(n)}</option>`)
      .join('')
  );
}

export async function render(outlet) {
  let destroyed = false;
  let spreadItems = [];
  let results = [];
  let resultsTotal = 0;
  let search = '';
  let searchTimer = null;
  let spreadSeq = 0;
  let resultsSeq = 0;

  outlet.innerHTML = `
    <div class="card">
      <div class="card-head">
        <div class="card-title">
          <h2>Spread Transactions</h2>
          <span class="hint">Choose how many months each transaction is spread over and the day of the month its installments fall on.</span>
        </div>
        <span class="badge" id="ms-spread-count">0 spread</span>
      </div>
      <div id="ms-spread-wrap"></div>
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">
          <h2>Add to Month Spread</h2>
          <span class="hint">Search for any transaction and select it to move it into the Spread Transactions list.</span>
        </div>
      </div>
      <div class="toolbar" style="margin-bottom:12px">
        <label class="field grow">
          <span class="field-label">Search Transactions</span>
          <input type="search" class="input" id="ms-search" placeholder="Description, account, category…" />
        </label>
      </div>
      <div id="ms-results-info" class="hint muted" style="margin-bottom:8px"></div>
      <div id="ms-results-wrap"></div>
    </div>`;

  const meta = getMeta() || {};
  const catNames = (meta.categories || []).map((c) => c.name);
  const necNames = (meta.necessity_levels || []).map((n) => n.name);

  const spreadWrap = outlet.querySelector('#ms-spread-wrap');
  const spreadCount = outlet.querySelector('#ms-spread-count');
  const searchInput = outlet.querySelector('#ms-search');
  const resultsWrap = outlet.querySelector('#ms-results-wrap');
  const resultsInfo = outlet.querySelector('#ms-results-info');

  function emptyState(title, message) {
    return `
      <div class="empty-state compact">
        <h3>${api.esc(title)}</h3>
        <p>${api.esc(message)}</p>
      </div>`;
  }

  function renderSpread() {
    spreadCount.textContent = `${spreadItems.length} spread`;
    if (!spreadItems.length) {
      spreadWrap.innerHTML = emptyState(
        'No spread transactions',
        'Search below for a transaction and select it to spread it across monthly installments.'
      );
      return;
    }
    spreadWrap.innerHTML = `
      <div class="table-wrap">
        <table class="data data-spread">
          <thead>
            <tr>
              <th>Date</th><th>Description</th><th>Account</th><th>Category</th><th>Necessity</th>
              <th class="num">Amount</th><th>Months</th><th>Day of Month</th><th></th>
            </tr>
          </thead>
          <tbody>
            ${spreadItems
              .map((item) => {
                const amount = Number(item.amount) || 0;
                const months = Math.max(1, Number(item.month_spread) || 1);
                const day = item.spread_day == null ? 1 : Math.min(31, Math.max(1, Number(item.spread_day) || 1));
                const desc = api.esc(item.description || '');
                const cls = amount < 0 ? 'neg' : 'pos';
                return `
                  <tr data-id="${api.esc(item.id)}">
                    <td class="mono td-muted">${api.esc(item.date || '')}</td>
                    <td class="td-desc" title="${desc}"><div class="desc-wrap"><span class="desc-text">${desc || '<span class="td-muted">—</span>'}</span></div></td>
                    <td class="td-muted">${api.esc(item.account || '')}</td>
                    <td><select class="select ms-cat" data-field="category" data-id="${api.esc(item.id)}">${selectedOptions(catNames, item.category || '')}</select></td>
                    <td><select class="select ms-nec" data-field="necessity_level" data-id="${api.esc(item.id)}">${selectedOptions(necNames, item.necessity_level || '')}</select></td>
                    <td class="num ${cls}">${currency(amount)}</td>
                    <td><input type="number" class="input ms-months" data-field="month_spread" data-id="${api.esc(item.id)}" min="1" max="1200" step="1" value="${api.esc(months)}"></td>
                    <td><input type="number" class="input ms-day" data-field="spread_day" data-id="${api.esc(item.id)}" min="1" max="31" step="1" value="${api.esc(day)}"></td>
                    <td class="td-actions"><button type="button" class="btn btn-ghost btn-sm" data-action="remove" data-id="${api.esc(item.id)}">Remove</button></td>
                  </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  function renderResults() {
    if (search) {
      resultsInfo.textContent = resultsTotal
        ? `${resultsTotal} matching transaction${resultsTotal === 1 ? '' : 's'}.`
        : '';
    } else {
      resultsInfo.textContent = resultsTotal
        ? `Showing the latest ${results.length} of ${resultsTotal} transaction${resultsTotal === 1 ? '' : 's'}.`
        : '';
    }
    if (!results.length) {
      resultsWrap.innerHTML = search
        ? emptyState('No matching transactions', 'Try a different description, account, or category.')
        : emptyState('No transactions to add', 'Every transaction is already spread or there are no transactions in this dataset.');
      return;
    }
    resultsWrap.innerHTML = `
      <div class="table-wrap">
        <table class="data data-spread">
          <thead>
            <tr>
              <th>Date</th><th>Description</th><th>Account</th><th>Category</th>
              <th class="num">Amount</th><th></th>
            </tr>
          </thead>
          <tbody>
            ${results
              .map((item) => {
                const amount = Number(item.amount) || 0;
                const desc = api.esc(item.description || '');
                const cls = amount < 0 ? 'neg' : 'pos';
                const incomeBadge = amount > 0 ? '<span class="badge badge-income"><span class="dot"></span>Income</span>' : '';
                const ignoredBadge = item.ignore ? '<span class="badge badge-ignored">Ignored</span>' : '';
                return `
                  <tr data-id="${api.esc(item.id)}">
                    <td class="mono td-muted">${api.esc(item.date || '')}</td>
                    <td class="td-desc" title="${desc}"><div class="desc-wrap"><span class="desc-text">${desc || '<span class="td-muted">—</span>'}</span>${incomeBadge}${ignoredBadge}</div></td>
                    <td class="td-muted">${api.esc(item.account || '')}</td>
                    <td class="td-muted">${api.esc(item.category || '—')}</td>
                    <td class="num ${cls}">${currency(amount)}</td>
                    <td class="td-actions"><button type="button" class="btn btn-primary btn-sm" data-action="select" data-id="${api.esc(item.id)}">Select</button></td>
                  </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  async function loadSpread() {
    const seq = ++spreadSeq;
    try {
      const items = [];
      let page = 1;
      let pages = 1;
      do {
        const res = await api.getTransactions({
          spread_only: true,
          hide_ignored: false,
          page,
          page_size: 500,
          sort: 'date',
          order: 'desc',
        });
        if (destroyed || seq !== spreadSeq) return;
        items.push(...(res.items || []));
        pages = Number(res.pages) || 1;
        page += 1;
      } while (page <= pages);
      spreadItems = items;
      renderSpread();
    } catch (err) {
      if (destroyed || seq !== spreadSeq) return;
      toast(err.message || 'Failed to load spread transactions', 'error');
    }
  }

  async function loadResults() {
    const seq = ++resultsSeq;
    try {
      const res = await api.getTransactions({
        hide_spread: true,
        hide_ignored: false,
        search: search || undefined,
        page: 1,
        page_size: 25,
        sort: 'date',
        order: 'desc',
      });
      if (destroyed || seq !== resultsSeq) return;
      results = res.items || [];
      resultsTotal = Number(res.total) || 0;
      renderResults();
    } catch (err) {
      if (destroyed || seq !== resultsSeq) return;
      toast(err.message || 'Failed to search transactions', 'error');
    }
  }

  // --- Spread list events ------------------------------------------

  spreadWrap.addEventListener('change', async (e) => {
    const target = e.target;
    const field = target && target.dataset ? target.dataset.field : null;
    if (!field) return;
    const id = Number(target.dataset.id);
    const item = spreadItems.find((it) => Number(it.id) === id);
    if (!item) return;

    if (field === 'category' || field === 'necessity_level') {
      const current = item[field] || '';
      const value = target.value || '';
      if (value === current) return;
      try {
        await api.patchTransactions([{ id, [field]: value }]);
        item[field] = value;
        toast(`Updated "${item.description}".`, 'success');
      } catch (err) {
        target.value = current;
        toast(err.message || 'Failed to update spread transaction', 'error');
      }
      return;
    }

    const tr = target.closest('tr');
    const monthsInput = tr.querySelector('[data-field="month_spread"]');
    const dayInput = tr.querySelector('[data-field="spread_day"]');
    const currentMonths = Math.max(1, Number(item.month_spread) || 1);
    const currentDay = item.spread_day == null ? 1 : Number(item.spread_day);

    const months = parseMonths(monthsInput.value);
    if (months === null) {
      monthsInput.value = String(currentMonths);
      dayInput.value = String(currentDay);
      toast('Months must be a whole number between 1 and 1200.', 'error');
      return;
    }
    const day = parseDay(dayInput.value);
    if (day === null) {
      monthsInput.value = String(currentMonths);
      dayInput.value = String(currentDay);
      toast('Day of Month must be a whole number between 1 and 31.', 'error');
      return;
    }
    if (months === currentMonths && day === currentDay) return;

    try {
      await api.patchTransactions([{ id, month_spread: months, spread_day: day }]);
      item.month_spread = months;
      item.spread_day = day;
      monthsInput.value = String(months);
      dayInput.value = String(day);
      toast(`Updated "${item.description}".`, 'success');
      // Spread dates can change the dataset's displayed date bounds.
      reloadMeta().catch(() => {});
    } catch (err) {
      monthsInput.value = String(currentMonths);
      dayInput.value = String(currentDay);
      toast(err.message || 'Failed to update spread transaction', 'error');
    }
  });

  spreadWrap.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action="remove"]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const item = spreadItems.find((it) => Number(it.id) === id);
    if (!item) return;
    btn.disabled = true;
    try {
      await api.patchTransactions([{ id, month_spread: 1, spread_day: null }]);
      toast(`Removed "${item.description}" from Month Spread.`, 'success');
      reloadMeta().catch(() => {});
      await Promise.all([loadSpread(), loadResults()]);
    } catch (err) {
      btn.disabled = false;
      toast(err.message || 'Failed to remove spread transaction', 'error');
    }
  });

  // --- Search results events ---------------------------------------

  resultsWrap.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action="select"]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const item = results.find((it) => Number(it.id) === id);
    if (!item) return;
    btn.disabled = true;
    const day = originalDay(item.date);
    try {
      await api.patchTransactions([{ id, month_spread: 2, spread_day: day }]);
      toast(`Moved "${item.description}" to Spread Transactions.`, 'success');
      reloadMeta().catch(() => {});
      await Promise.all([loadSpread(), loadResults()]);
    } catch (err) {
      btn.disabled = false;
      toast(err.message || 'Failed to move transaction to Spread Transactions', 'error');
    }
  });

  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      search = searchInput.value.trim();
      loadResults();
    }, 300);
  });

  renderSpread();
  renderResults();
  await Promise.all([loadSpread(), loadResults()]);

  return function cleanup() {
    destroyed = true;
    clearTimeout(searchTimer);
  };
}
