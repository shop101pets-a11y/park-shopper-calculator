// If the server ever answers a data request with "locked" (the passcode was
// changed, or this phone's sign-in expired), put the lock screen back up.
const nativeFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const response = await nativeFetch(...args);
  const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
  if (response.status === 401 && url.startsWith('/api/') && !url.startsWith('/api/session')) relockApp();
  return response;
};

const TAX_RATE = 0.065;
const FEE_LOW = 3;
const FEE_HIGH = 5;
const FEE_THRESHOLD = 25;
const FEE_PREMIUM = 10;
const FEE_PREMIUM_THRESHOLD = 100;
const SHIPPING_FEES = { light: 7.75, normal: 8.35, heavy: 9.86, none: 0 };

/**
 * Core pricing formulas. Tax applies to the extended price (unit price x
 * quantity); the shopper fee is per unit (one shopping trip per item), so
 * its $25 threshold checks the unit price, then scales by quantity.
 */
function calcExtendedPrice(price, quantity) {
  return price * quantity;
}

function calcTax(price, quantity) {
  return Math.round(calcExtendedPrice(price, quantity) * TAX_RATE * 100) / 100;
}

function calcShopperFeePerUnit(price) {
  if (price >= FEE_PREMIUM_THRESHOLD) return FEE_PREMIUM;
  return price < FEE_THRESHOLD ? FEE_LOW : FEE_HIGH;
}

function calcShopperFee(price, quantity) {
  return calcShopperFeePerUnit(price) * quantity;
}

function calcItemTotal(price, quantity) {
  return Math.round((calcExtendedPrice(price, quantity) + calcTax(price, quantity) + calcShopperFee(price, quantity)) * 100) / 100;
}

function formatMoney(n) {
  return n % 1 === 0 ? `$${n}` : `$${n.toFixed(2)}`;
}

let items = [];

const form = document.getElementById('item-form');
const nameInput = document.getElementById('item-name');
const priceInput = document.getElementById('item-price');
const quantityInput = document.getElementById('item-quantity');
const itemsList = document.getElementById('items-list');
const emptyState = document.getElementById('empty-state');
const summaryOutput = document.getElementById('summary-output');
const copyBtn = document.getElementById('copy-btn');
const clearAllBtn = document.getElementById('clear-all');
const weightInputs = document.querySelectorAll('input[name="package-weight"]');
const createLinkBtn = document.getElementById('create-link-btn');
const paymentLinkResult = document.getElementById('payment-link-result');
const paymentLinkUrlInput = document.getElementById('payment-link-url');
const copyLinkBtn = document.getElementById('copy-link-btn');
const paymentLinkError = document.getElementById('payment-link-error');

const customShippingInput = document.getElementById('custom-shipping-input');

function getSelectedWeight() {
  return document.querySelector('input[name="package-weight"]:checked').value;
}

function getCustomShipping() {
  const value = parseFloat(customShippingInput.value);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function getShippingFee() {
  const weight = getSelectedWeight();
  return weight === 'custom' ? (getCustomShipping() ?? 0) : SHIPPING_FEES[weight];
}

// Typing an amount means they want it - select Custom instead of making
// them click the radio first.
customShippingInput.addEventListener('input', () => {
  document.querySelector('input[name="package-weight"][value="custom"]').checked = true;
  render();
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = nameInput.value.trim();
  const price = parseFloat(priceInput.value);
  const quantity = parseInt(quantityInput.value, 10);
  if (!name || isNaN(price) || price < 0 || !Number.isInteger(quantity) || quantity < 1) return;

  items.push({ id: Date.now(), name, price, quantity });
  nameInput.value = '';
  priceInput.value = '';
  quantityInput.value = '1';
  nameInput.focus();
  render();
});

clearAllBtn.addEventListener('click', () => {
  items = [];
  render();
});

itemsList.addEventListener('click', (e) => {
  const btn = e.target.closest('.btn-remove');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  items = items.filter((item) => item.id !== id);
  render();
});

weightInputs.forEach((input) => input.addEventListener('change', render));

copyBtn.addEventListener('click', async () => {
  const text = summaryOutput.textContent;
  if (!text) return;
  await copyText(text);
  copyBtn.textContent = 'Copied!';
  copyBtn.classList.add('copied');
  setTimeout(() => {
    copyBtn.textContent = 'Copy to clipboard';
    copyBtn.classList.remove('copied');
  }, 1500);
});

copyLinkBtn.addEventListener('click', async () => {
  const url = paymentLinkUrlInput.value;
  if (!url) return;
  await copyText(url);
  copyLinkBtn.textContent = 'Copied!';
  setTimeout(() => {
    copyLinkBtn.textContent = 'Copy link';
  }, 1500);
});

createLinkBtn.addEventListener('click', async () => {
  if (!items.length) return;

  paymentLinkError.style.display = 'none';
  paymentLinkResult.style.display = 'none';

  if (getSelectedWeight() === 'custom' && getCustomShipping() === null) {
    paymentLinkError.textContent = 'Enter a shipping amount for Custom (use 0 for free shipping).';
    paymentLinkError.style.display = 'block';
    return;
  }

  createLinkBtn.disabled = true;
  createLinkBtn.textContent = 'Creating link...';

  try {
    const response = await fetch('/api/create-payment-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: items.map((item) => ({ name: item.name, price: item.price, quantity: item.quantity })),
        packageWeight: getSelectedWeight(),
        customShipping: getCustomShipping(),
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }

    paymentLinkUrlInput.value = data.url;
    paymentLinkResult.style.display = 'flex';
  } catch (err) {
    paymentLinkError.textContent = `Couldn't create payment link: ${err.message}`;
    paymentLinkError.style.display = 'block';
  } finally {
    createLinkBtn.disabled = false;
    createLinkBtn.textContent = 'Create Square payment link';
  }
});

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    const temp = document.createElement('textarea');
    temp.value = text;
    temp.style.position = 'fixed';
    temp.style.opacity = '0';
    document.body.appendChild(temp);
    temp.select();
    document.execCommand('copy');
    document.body.removeChild(temp);
  }
}

function render() {
  itemsList.innerHTML = '';
  emptyState.style.display = items.length ? 'none' : 'block';
  createLinkBtn.disabled = !items.length;

  items.forEach((item) => {
    const tax = calcTax(item.price, item.quantity);
    const fee = calcShopperFee(item.price, item.quantity);
    const total = calcItemTotal(item.price, item.quantity);
    const qtySuffix = item.quantity > 1 ? ` x${item.quantity}` : '';

    const li = document.createElement('li');
    li.className = 'item-row';
    li.innerHTML = `
      <div class="item-info">
        <span class="item-name">${escapeHtml(item.name)}${qtySuffix}</span>
        <span class="item-detail">${formatMoney(item.price)}${qtySuffix} + ${formatMoney(tax)} tax + ${formatMoney(fee)} fee</span>
      </div>
      <span class="item-total">${formatMoney(total)}</span>
      <button class="btn-remove" data-id="${item.id}" title="Remove" type="button">&times;</button>
    `;
    itemsList.appendChild(li);
  });

  summaryOutput.textContent = buildSummary();
  paymentLinkResult.style.display = 'none';
  paymentLinkError.style.display = 'none';
}

function buildSummary() {
  if (!items.length) return '';

  const blocks = items.map((item) => {
    const extended = calcExtendedPrice(item.price, item.quantity);
    const tax = calcTax(item.price, item.quantity);
    const fee = calcShopperFee(item.price, item.quantity);
    const total = calcItemTotal(item.price, item.quantity);
    const qtySuffix = item.quantity > 1 ? ` x${item.quantity}` : '';
    return [
      `${item.name}${qtySuffix} - ${formatMoney(extended)} (+${formatMoney(tax)} tax)`,
      `shopper fee - ${formatMoney(fee)}`,
      `total ${formatMoney(total)}`,
    ].join('\n');
  });

  const shippingFee = getShippingFee();
  const itemsTotal = items.reduce((sum, item) => sum + calcItemTotal(item.price, item.quantity), 0);
  const orderTotal = Math.round((itemsTotal + shippingFee) * 100) / 100;

  let text = blocks.join('\n\n');
  text += `\n\n---\nshipping - ${formatMoney(shippingFee)}\norder total ${formatMoney(orderTotal)}`;

  return text;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// --- Tabs ---
const appEl = document.querySelector('.app');
const tabs = {
  calculator: { btn: document.getElementById('tab-calculator'), view: document.getElementById('calculator-view'), wide: false },
  finances: { btn: document.getElementById('tab-finances'), view: document.getElementById('finances-view'), wide: true },
  tracking: { btn: document.getElementById('tab-tracking'), view: document.getElementById('tracking-view'), wide: true },
  shoppingList: { btn: document.getElementById('tab-shopping-list'), view: document.getElementById('shopping-list-view'), wide: true },
};

Object.entries(tabs).forEach(([name, tab]) => {
  tab.btn.addEventListener('click', () => switchTab(name));
});

function switchTab(activeName) {
  let wide = false;
  Object.entries(tabs).forEach(([name, tab]) => {
    const isActive = name === activeName;
    tab.view.classList.toggle('hidden', !isActive);
    tab.btn.classList.toggle('active', isActive);
    tab.btn.setAttribute('aria-selected', String(isActive));
    if (isActive) wide = tab.wide;
  });
  appEl.classList.toggle('wide', wide);
  if (activeName === 'tracking') loadTracking();
  if (activeName === 'shoppingList') loadShoppingList();
}

// --- Finances ---
// Rows pulled from Square give us the revenue side (customer, item, qty,
// itemPrice, shipping, shopperFee). Discount is picked by hand and drives
// cost; shippingCost is entered by hand, since Square has no visibility
// into what we actually pay for either.
let financeRows = [];

// itemPrice already includes 6.5% tax (retail * 1.065), so scaling it by
// (1 - discount) applies the discount to retail and keeps the same tax rate:
// (retail * (1 - discount)) * 1.065 === itemPrice * (1 - discount)
function calcCost(row) {
  return row.itemPrice * (1 - row.discount / 100);
}

const syncOrdersBtn = document.getElementById('sync-orders-btn');
const syncError = document.getElementById('sync-error');
const financeTableBody = document.getElementById('finance-table-body');
const financeEmptyState = document.getElementById('finance-empty-state');
const statOrders = document.getElementById('stat-orders');
const statCredit = document.getElementById('stat-credit');
const statDebit = document.getElementById('stat-debit');
const statEarnings = document.getElementById('stat-earnings');
const statShopperFee = document.getElementById('stat-shopper-fee');
const statTips = document.getElementById('stat-tips');
const financeMonthFilterSelect = document.getElementById('finance-month-filter');

let financeMonthFilter = '';

// Buckets orders by the actual order date (not whenever we happened to
// sync), same reasoning order_created_at exists for in the first place.
function monthKey(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(key) {
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

// Rebuilds the dropdown's options from whatever months actually have
// orders right now - called whenever financeRows changes, not on every
// render, so the open dropdown doesn't get rebuilt while picking a month.
function populateFinanceMonthOptions() {
  const keys = [...new Set(financeRows.map((r) => monthKey(r.orderDate)).filter(Boolean))]
    .sort()
    .reverse();
  financeMonthFilterSelect.innerHTML = '<option value="">All months</option>'
    + keys.map((k) => `<option value="${k}">${monthLabel(k)}</option>`).join('');

  if (keys.includes(financeMonthFilter)) {
    financeMonthFilterSelect.value = financeMonthFilter;
  } else {
    financeMonthFilter = '';
    financeMonthFilterSelect.value = '';
  }
}

financeMonthFilterSelect.addEventListener('change', () => {
  financeMonthFilter = financeMonthFilterSelect.value;
  renderFinances();
});

async function loadFinanceRows() {
  try {
    const response = await fetch('/api/finance-rows');
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
    financeRows = data.rows;
    populateFinanceMonthOptions();
    renderFinances();
  } catch (err) {
    syncError.textContent = `Couldn't load saved orders: ${err.message}`;
    syncError.style.display = 'block';
  }
}

syncOrdersBtn.addEventListener('click', async () => {
  syncError.style.display = 'none';
  syncOrdersBtn.disabled = true;
  syncOrdersBtn.textContent = 'Syncing...';

  try {
    const response = await fetch('/api/sync-orders');
    const data = await response.json();

    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }

    financeRows = data.rows;
    populateFinanceMonthOptions();
    renderFinances();
  } catch (err) {
    syncError.textContent = `Couldn't sync from Square: ${err.message}`;
    syncError.style.display = 'block';
  } finally {
    syncOrdersBtn.disabled = false;
    syncOrdersBtn.textContent = 'Sync from Square';
  }
});

// --- Pirate Ship shipping cost import ---
const shippingFileInput = document.getElementById('shipping-file-input');
const previewImportBtn = document.getElementById('preview-import-btn');
const importPreview = document.getElementById('import-preview');
const importMatchesEl = document.getElementById('import-matches');
const importUnmatchedEl = document.getElementById('import-unmatched');
const confirmImportBtn = document.getElementById('confirm-import-btn');
const importError = document.getElementById('import-error');

let pendingImportMatches = [];

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });
}

shippingFileInput.addEventListener('change', () => {
  previewImportBtn.disabled = !shippingFileInput.files.length;
  importPreview.style.display = 'none';
  importError.style.display = 'none';
});

previewImportBtn.addEventListener('click', async () => {
  const file = shippingFileInput.files[0];
  if (!file) return;

  importError.style.display = 'none';
  previewImportBtn.disabled = true;
  previewImportBtn.textContent = 'Reading file...';

  try {
    const fileBase64 = await readFileAsBase64(file);
    const response = await fetch('/api/match-shipping', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'preview', fileBase64 }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }

    pendingImportMatches = data.matches;
    renderImportPreview(data.matches, data.unmatched);
  } catch (err) {
    importError.textContent = `Couldn't preview import: ${err.message}`;
    importError.style.display = 'block';
  } finally {
    previewImportBtn.disabled = false;
    previewImportBtn.textContent = 'Preview import';
  }
});

confirmImportBtn.addEventListener('click', async () => {
  if (!pendingImportMatches.length) return;

  importError.style.display = 'none';
  confirmImportBtn.disabled = true;
  confirmImportBtn.textContent = 'Applying...';

  try {
    const response = await fetch('/api/match-shipping', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'apply', matches: pendingImportMatches }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }

    importPreview.style.display = 'none';
    shippingFileInput.value = '';
    previewImportBtn.disabled = true;
    pendingImportMatches = [];
    await loadFinanceRows();
  } catch (err) {
    importError.textContent = `Couldn't apply import: ${err.message}`;
    importError.style.display = 'block';
  } finally {
    confirmImportBtn.disabled = false;
    confirmImportBtn.textContent = 'Confirm import';
  }
});

function renderImportPreview(matches, unmatched) {
  importMatchesEl.innerHTML = matches.map((m) => `
    <div class="import-match${m.ambiguous ? ' ambiguous' : ''}">
      <div class="import-match-title">${escapeHtml(m.recipient)} → ${escapeHtml(m.matchedCustomer)} - ${formatMoney(m.cost)}</div>
      <div class="import-match-detail">
        ${m.ambiguous ? 'Multiple orders found for this name, picked closest by date. ' : ''}
        Split across: ${m.rows.map((r) => `${escapeHtml(r.item)} (${formatMoney(r.shippingCost)})`).join(', ')}
      </div>
    </div>
  `).join('');

  importUnmatchedEl.innerHTML = unmatched.map((u) => `
    <div class="import-unmatched-item">${escapeHtml(u.recipient)} - ${formatMoney(u.cost)}: ${escapeHtml(u.reason)}</div>
  `).join('');

  importPreview.style.display = matches.length || unmatched.length ? 'flex' : 'none';
}

financeTableBody.addEventListener('change', async (e) => {
  const field = e.target.dataset.field;
  if (!field) return;
  const id = Number(e.target.closest('tr').dataset.id);
  const row = financeRows.find((r) => r.id === id);
  if (!row) return;

  const value = Number(e.target.value);
  const previousValue = row[field];
  row[field] = value;
  renderFinances();

  try {
    const response = await fetch('/api/finance-rows', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, field, value }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
  } catch (err) {
    row[field] = previousValue;
    renderFinances();
    syncError.textContent = `Couldn't save change: ${err.message}`;
    syncError.style.display = 'block';
  }
});

function renderFinances() {
  financeTableBody.innerHTML = '';

  const filteredRows = financeMonthFilter
    ? financeRows.filter((row) => monthKey(row.orderDate) === financeMonthFilter)
    : financeRows;

  financeEmptyState.style.display = filteredRows.length ? 'none' : 'block';
  financeEmptyState.textContent = financeRows.length ? 'No orders in this month.' : 'No orders yet.';

  const orderIds = new Set();
  let debitBalance = 0;
  let creditBalance = 0;
  let shopperFeeSum = 0;
  let tipSum = 0;

  filteredRows.forEach((row) => {
    orderIds.add(row.orderId);

    const total = row.itemPrice + row.shopperFee + row.tip + row.shipping;
    const cost = calcCost(row);
    const totalCost = cost + row.shippingCost + row.squareFee;
    debitBalance += total;
    creditBalance += totalCost;
    shopperFeeSum += row.shopperFee;
    tipSum += row.tip;

    const tr = document.createElement('tr');
    tr.dataset.id = row.id;
    // data-label feeds the phone layout, where each row becomes a card and
    // every value carries its column's name.
    tr.innerHTML = `
      <td data-label="Customer">${escapeHtml(row.customer)}</td>
      <td data-label="Item">${escapeHtml(row.item)}</td>
      <td data-label="Qty">${row.quantity}</td>
      <td data-label="Item price">${formatMoney(row.itemPrice)}</td>
      <td data-label="Shopper fee">${formatMoney(row.shopperFee)}</td>
      <td data-label="Tip">${formatMoney(row.tip)}</td>
      <td data-label="Shipping">${formatMoney(row.shipping)}</td>
      <td data-label="Total">${formatMoney(total)}</td>
      <td data-label="Discount">
        <select data-field="discount">
          <option value="20" ${row.discount === 20 ? 'selected' : ''}>20%</option>
          <option value="35" ${row.discount === 35 ? 'selected' : ''}>35%</option>
          <option value="40" ${row.discount === 40 ? 'selected' : ''}>40%</option>
        </select>
      </td>
      <td data-label="Cost">${formatMoney(cost)}</td>
      <td data-label="Shipping cost"><input type="number" step="0.01" min="0" data-field="shippingCost" value="${row.shippingCost}"></td>
      <td data-label="Square fee">${formatMoney(row.squareFee)}</td>
      <td data-label="Total cost">${formatMoney(totalCost)}</td>
      <td data-label="Earnings">${formatMoney(total - totalCost)}</td>
    `;
    financeTableBody.appendChild(tr);
  });

  statOrders.textContent = orderIds.size;
  statCredit.textContent = formatMoney(Math.round(creditBalance * 100) / 100);
  statDebit.textContent = formatMoney(Math.round(debitBalance * 100) / 100);
  statEarnings.textContent = formatMoney(Math.round((debitBalance - creditBalance) * 100) / 100);
  statShopperFee.textContent = formatMoney(Math.round(shopperFeeSum * 100) / 100);
  statTips.textContent = formatMoney(Math.round(tipSum * 100) / 100);
}

// --- Message log and duplicate-text warnings ---
// Every text started from the app is written down (who, when, which kind) so
// nobody texts a customer someone else just texted.
let lastMessages = {}; // customer key -> { items: { by, at }, tracking: { by, at } }
const messageHistory = {}; // customer key -> { open, loading, items, error }
const REPEAT_TEXT_HOURS = 24;
const MESSAGE_KIND_LABELS = { items: 'found items', tracking: 'tracking number' };

function customerKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function timeAgo(iso) {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours > 1 ? 's' : ''} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days > 1 ? 's' : ''} ago`;
}

function applyLastMessages(map) {
  if (map && typeof map === 'object') lastMessages = map;
}

function latestMessageTo(customer) {
  const kinds = lastMessages[customerKey(customer)];
  if (!kinds) return null;
  return Object.entries(kinds)
    .map(([kind, m]) => ({ kind, by: m.by, at: m.at }))
    .sort((a, b) => new Date(b.at) - new Date(a.at))[0] || null;
}

// What to double-check before texting this customer: they belong to someone
// else, or the same kind of text already went out recently.
function textingCautions(customer, kind) {
  const me = rememberedUser();
  const cautions = [];
  const owner = kind === 'items' ? customerAssignee(customer) : '';
  if (owner && me && owner !== me) cautions.push(`This customer is assigned to ${owner}.`);
  const last = lastMessages[customerKey(customer)]?.[kind];
  if (last && Date.now() - new Date(last.at).getTime() < REPEAT_TEXT_HOURS * 3600 * 1000) {
    const who = last.by === me ? 'You' : last.by;
    cautions.push(`${who} already texted them the ${MESSAGE_KIND_LABELS[kind]} ${timeAgo(last.at)}.`);
  }
  return cautions;
}

function confirmTexting(customer, kind) {
  const cautions = textingCautions(customer, kind);
  if (!cautions.length) return true;
  return confirm(`Before you text ${customer}:\n\n${cautions.map((c) => `\u2022 ${c}`).join('\n')}\n\nSend anyway?`);
}

// Writes the text into the log. Kept to a quick background request (keepalive
// lets it finish even as the phone switches to the Messages app).
function logMessage(customer, kind, body) {
  const me = rememberedUser();
  if (!me) return Promise.resolve();
  const key = customerKey(customer);
  lastMessages = { ...lastMessages, [key]: { ...(lastMessages[key] || {}), [kind]: { by: me, at: new Date().toISOString() } } };
  refreshMessageStatus();
  return fetch('/api/shopping-list', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'log-message', customer, kind, body, sentBy: me }),
    keepalive: true,
  }).catch(() => {
    // the text itself isn't affected; it just won't show in the log
  });
}

function refreshMessageStatus() {
  if (shoppingRequests.length) renderShoppingList();
  refreshTrackingMessageNotes();
}

// Keeps "2 hours ago" honest while the page stays open, without re-rendering
// (which would disturb anything being typed).
setInterval(() => {
  if (!appUnlocked || document.hidden) return;
  document.querySelectorAll('.texted-badge').forEach((badge) => {
    const last = latestMessageTo(badge.dataset.customer);
    if (last) badge.textContent = `Texted by ${last.by} \u00b7 ${timeAgo(last.at)}`;
  });
  refreshTrackingMessageNotes();
}, 60000);

// --- Tracking ---
const trackingTableBody = document.getElementById('tracking-table-body');
const trackingEmptyState = document.getElementById('tracking-empty-state');
const finishPackingBtn = document.getElementById('finish-packing-btn');
const trackingSearchInput = document.getElementById('tracking-search');
let trackingSearch = '';

// Matches the customer, their phone/Instagram, the items, the carrier and the
// tracking number. A phone number is compared by digits only (customers type
// theirs every which way), and so is a tracking number with spaces in it.
function matchesTrackingSearch(order, query) {
  if (!query) return true;

  const entries = trackingEntries(order);
  const text = [
    order.customer, order.contactPhone, order.contactInstagram,
    order.items.join(' '), order.trackingNumber,
    ...entries.map((e) => e.carrier),
  ].filter(Boolean).some((value) => String(value).toLowerCase().includes(query));
  if (text) return true;

  const looksLikeNumber = /^[\d\s().+-]+$/.test(query);
  const queryDigits = query.replace(/\D/g, '');
  if (!looksLikeNumber || queryDigits.length < 3) return false;
  return [order.contactPhone, order.trackingNumber]
    .filter(Boolean)
    .some((value) => String(value).replace(/\D/g, '').includes(queryDigits));
}

// Hides the rows that don't match rather than rebuilding the table, so ticked
// "Packed" boxes and a half-typed tracking number survive while searching.
function applyTrackingSearch() {
  const rows = [...trackingTableBody.querySelectorAll('tr')];
  let shown = 0;
  rows.forEach((tr) => {
    const match = matchesTrackingSearch(tr._order, trackingSearch);
    tr.style.display = match ? '' : 'none';
    if (match) shown += 1;
  });
  if (!rows.length) return;
  trackingEmptyState.textContent = 'No orders match that search.';
  trackingEmptyState.style.display = shown ? 'none' : 'block';
}

trackingSearchInput.addEventListener('input', () => {
  trackingSearch = trackingSearchInput.value.trim().toLowerCase();
  applyTrackingSearch();
});

trackingTableBody.addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-copy-tracking');
  if (!btn) return;

  await copyText(btn.dataset.tracking);
  const original = btn.textContent;
  btn.textContent = 'Copied!';
  setTimeout(() => {
    btn.textContent = original;
  }, 1500);
});

trackingTableBody.addEventListener('change', (e) => {
  const checkbox = e.target.closest('.packed-checkbox');
  if (!checkbox) return;
  checkbox.closest('tr').classList.toggle('packed-row', checkbox.checked);
});

finishPackingBtn.addEventListener('click', async () => {
  // Only orders you can see: a ticked order hidden by the search stays untouched.
  const checkedRows = [...trackingTableBody.querySelectorAll('.packed-checkbox:checked')]
    .filter((cb) => cb.closest('tr').style.display !== 'none');
  if (!checkedRows.length) return;

  if (!confirm(`Finish packing ${checkedRows.length} order${checkedRows.length > 1 ? 's' : ''}? They'll be removed from this list (Finances keeps all their data), and any matching Shopping List items will be deleted.`)) {
    return;
  }

  const orderIds = [...new Set(checkedRows.flatMap((cb) => JSON.parse(cb.dataset.orderIds)))];

  try {
    const response = await fetch('/api/tracking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderIds }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
    await loadTracking();
  } catch (err) {
    trackingEmptyState.textContent = `Couldn't finish packing: ${err.message}`;
    trackingEmptyState.style.display = 'block';
  }
});

async function loadTracking() {
  try {
    const response = await fetch('/api/tracking');
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
    applyLastMessages(data.lastMessages);
    renderTracking(data.orders);
  } catch (err) {
    trackingTableBody.innerHTML = '';
    trackingEmptyState.textContent = `Couldn't load tracking: ${err.message}`;
    trackingEmptyState.style.display = 'block';
  }
}

function renderTracking(orders) {
  trackingTableBody.innerHTML = '';
  trackingEmptyState.textContent = 'No orders yet.';
  trackingEmptyState.style.display = orders.length ? 'none' : 'block';

  orders.forEach((order) => {
    const tr = document.createElement('tr');
    // Kept on the row so editing a tracking number can refresh the carrier,
    // link and message button without reloading the whole table.
    tr._order = order;
    tr.innerHTML = `
      <td data-label="Packed"><label class="packed-label" title="Mark as packed"><input type="checkbox" class="packed-checkbox" aria-label="Packed" data-order-ids='${JSON.stringify(order.orderIds)}'></label></td>
      <td data-label="Customer">${escapeHtml(order.customer)}</td>
      <td data-label="Contact">${escapeHtml(order.contactPhone || order.contactInstagram || '')}</td>
      <td data-label="Items">${escapeHtml(order.items.join(', '))}</td>
      <td class="carrier-td" data-label="Carrier"></td>
      <td class="tracking-td" data-label="Tracking number" data-order-ids='${JSON.stringify(order.orderIds)}'></td>
      <td data-label="Order date">${order.orderDate ? new Date(order.orderDate).toLocaleDateString() : ''}</td>
      <td class="tracking-message-td" data-label="Message"></td>
    `;
    updateTrackingRow(tr);
    trackingTableBody.appendChild(tr);
  });
  applyTrackingSearch();
}

// --- Carrier + tracking link ---
// Square only gives us a carrier and link for labels bought through Pirate
// Ship. A number typed in by hand has neither, so work them out from the
// number's format (and fall back to a universal tracker) so every number can
// still be a clickable link to a tracking page.
const CARRIER_BY_KEYWORD = { usps: 'USPS', ups: 'UPS', fedex: 'FedEx', dhl: 'DHL' };

function normalizeCarrier(name) {
  const match = (name || '').toLowerCase().match(/usps|ups|fedex|dhl/);
  return match ? CARRIER_BY_KEYWORD[match[0]] : (name || '').trim();
}

function inferCarrier(number) {
  const n = number.replace(/\s+/g, '').toUpperCase();
  if (/^1Z[0-9A-Z]{16}$/.test(n)) return 'UPS';
  if (/^9[2-5]\d{18,22}$/.test(n) || /^[A-Z]{2}\d{9}US$/.test(n)) return 'USPS';
  if (/^96\d{20}$/.test(n) || /^(\d{12}|\d{15})$/.test(n)) return 'FedEx';
  if (/^\d{10}$/.test(n)) return 'DHL';
  return '';
}

function carrierTrackingUrl(carrier, number) {
  const n = encodeURIComponent(number.replace(/\s+/g, ''));
  switch (carrier) {
    case 'USPS': return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`;
    case 'UPS': return `https://www.ups.com/track?tracknum=${n}`;
    case 'FedEx': return `https://www.fedex.com/fedextrack/?trknbr=${n}`;
    case 'DHL': return `https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}`;
    default: return `https://parcelsapp.com/en/tracking/${n}`;
  }
}

// One entry per tracking number on the row (usually just one). The stored
// carrier and link only line up with a number when there's exactly one.
function trackingEntries(order) {
  const numbers = (order.trackingNumber || '').split(/\s*,\s*/).filter(Boolean);
  return numbers.map((number) => {
    const single = numbers.length === 1;
    const carrier = (single && normalizeCarrier(order.carrier)) || inferCarrier(number);
    const url = (single && order.trackingUrl) || carrierTrackingUrl(carrier, number);
    return { number, carrier, url };
  });
}

// Refreshes the cells that depend on the order's tracking number.
function updateTrackingRow(tr, editing) {
  const order = tr._order;
  const entries = trackingEntries(order);
  tr.querySelector('.carrier-td').textContent = [...new Set(entries.map((e) => e.carrier).filter(Boolean))].join(', ');
  tr.querySelector('.tracking-td').innerHTML = trackingCellHtml(order, entries, editing);
  tr.querySelector('.tracking-message-td').innerHTML = `
    <button type="button" class="send-message-btn send-tracking-msg-btn" ${order.trackingNumber ? '' : 'disabled'} ${order.trackingNumber ? '' : 'title="Add a tracking number first"'}>Send message</button>
    <span class="tracking-msg-note message-note"></span>
    <span class="tracking-last-msg"></span>
  `;
  // Set directly on this row: during the first render it isn't in the table yet.
  tr.querySelector('.tracking-last-msg').textContent = trackingLastMessageText(order);
}

function trackingLastMessageText(order) {
  const last = lastMessages[customerKey(order.customer)]?.tracking;
  return last ? `Texted by ${last.by} \u00b7 ${timeAgo(last.at)}` : '';
}

function refreshTrackingMessageNotes() {
  trackingTableBody.querySelectorAll('tr').forEach((tr) => {
    const line = tr.querySelector('.tracking-last-msg');
    if (line && tr._order) line.textContent = trackingLastMessageText(tr._order);
  });
}

// A saved number shows as a link to its tracking page with Copy / Edit; with
// none yet (or while editing) the cell is an input with Save.
function trackingCellHtml(order, entries, editing) {
  const number = order.trackingNumber;
  if (number && !editing) {
    const links = entries
      .map((e) => `<a class="tracking-number" href="${escapeHtml(e.url)}" target="_blank" rel="noopener">${escapeHtml(e.number)}</a>`)
      .join(', ');
    return `
      <span class="tracking-cell">
        ${links}
        <button class="btn-copy-tracking" type="button" data-tracking="${escapeHtml(number)}">Copy</button>
        <button class="btn-edit-tracking" type="button">Edit</button>
      </span>
    `;
  }
  return `
    <span class="tracking-cell">
      <input type="text" class="tracking-input" value="${escapeHtml(number || '')}" placeholder="Tracking number" aria-label="Tracking number" data-original="${escapeHtml(number || '')}">
      <button class="btn-save-tracking" type="button">Save</button>
      ${number ? '<button class="btn-edit-tracking-cancel" type="button">Cancel</button>' : ''}
    </span>
    <span class="tracking-error" style="display:none;"></span>
  `;
}

async function saveTracking(td) {
  const tr = td.closest('tr');
  const input = td.querySelector('.tracking-input');
  const saveBtn = td.querySelector('.btn-save-tracking');
  const errorEl = td.querySelector('.tracking-error');
  const value = input.value.trim();
  if (value === input.dataset.original) {
    // Nothing changed - just go back to the display state.
    updateTrackingRow(tr);
    return;
  }
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';
  errorEl.style.display = 'none';
  try {
    const response = await fetch('/api/tracking', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderIds: JSON.parse(td.dataset.orderIds), trackingNumber: value }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
    // A hand-typed number has no stored carrier or link - they're worked out
    // from the number itself.
    tr._order.trackingNumber = data.trackingNumber;
    tr._order.carrier = null;
    tr._order.trackingUrl = null;
    updateTrackingRow(tr);
  } catch (err) {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save';
    errorEl.textContent = `Couldn't save: ${err.message}`;
    errorEl.style.display = 'block';
  }
}

// "Hi Dee, here's the tracking num for USPS: <link>" - one line per package.
function buildTrackingMessage(order) {
  const name = customerFirstName(order.customer);
  return trackingEntries(order).map((e, i) => {
    const forCarrier = e.carrier ? ` for ${e.carrier}` : '';
    return i === 0
      ? `Hi ${name}, here's the tracking num${forCarrier}: ${e.url}`
      : `And the tracking num${forCarrier}: ${e.url}`;
  }).join('\n');
}

async function sendTrackingMessage(tr, btn) {
  const order = tr._order;
  if (!order.trackingNumber) return;
  if (!confirmTexting(order.customer, 'tracking')) return;
  const body = buildTrackingMessage(order);
  const phone = cleanPhoneNumber(order.contactPhone);
  logMessage(order.customer, 'tracking', body);

  if (phone && isPhoneBrowser()) {
    window.location.href = `sms:${phone}?&body=${encodeURIComponent(body)}`;
    return;
  }

  // No Messages app to open (computer), or only an Instagram handle / no
  // contact saved - put the text on the clipboard instead.
  await copyText(body);
  const where = phone ? 'your texting app' : order.contactInstagram ? 'Instagram' : 'a message';
  const note = tr.querySelector('.tracking-msg-note');
  note.textContent = phone || order.contactInstagram
    ? `Message copied - paste it into ${where}.`
    : 'No contact saved for this customer - message copied.';
  clearTimeout(note._hideTimer);
  note._hideTimer = setTimeout(() => { note.textContent = ''; }, 5000);
}

trackingTableBody.addEventListener('click', (e) => {
  const messageBtn = e.target.closest('.send-tracking-msg-btn');
  if (messageBtn) {
    if (!messageBtn.disabled) sendTrackingMessage(messageBtn.closest('tr'), messageBtn);
    return;
  }

  const td = e.target.closest('.tracking-td');
  if (!td) return;
  const tr = td.closest('tr');
  if (e.target.closest('.btn-save-tracking')) {
    saveTracking(td);
  } else if (e.target.closest('.btn-edit-tracking')) {
    updateTrackingRow(tr, true);
    tr.querySelector('.tracking-input').focus();
  } else if (e.target.closest('.btn-edit-tracking-cancel')) {
    updateTrackingRow(tr);
  }
});

trackingTableBody.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.classList.contains('tracking-input')) return;
  e.preventDefault();
  saveTracking(e.target.closest('.tracking-td'));
});

// --- Shopping List ---
let shoppingRequests = [];
let shoppingDisplay = 'card';
let shoppingTagFilter = '';
let shoppingStatusFilter = '';

// The three people splitting the list (matches api/_assignees.js). Which
// list a phone is showing is remembered on that phone, so everyone opens
// straight to their own.
const ASSIGNEES = ['Sam', 'Dars', 'Joana'];
const UNASSIGNED_FILTER = '__none';
const ASSIGNEE_FILTER_KEY = 'shoppingAssigneeFilter';
let shoppingAssigneeFilter = '';
try {
  shoppingAssigneeFilter = localStorage.getItem(ASSIGNEE_FILTER_KEY) || '';
} catch {
  // storage blocked (private mode) - just start on Everyone
}
let shoppingNoPhotoOnly = false;
let customerLinkState = {};
let unassignedPhotos = [];

const shoppingDisplayCardBtn = document.getElementById('shopping-display-card-btn');
const shoppingDisplayListBtn = document.getElementById('shopping-display-list-btn');
const shoppingTagFilterInput = document.getElementById('shopping-tag-filter');
const shoppingStatusFilterSelect = document.getElementById('shopping-status-filter');
const shoppingAssigneeFilterSelect = document.getElementById('shopping-assignee-filter');
shoppingAssigneeFilterSelect.value = shoppingAssigneeFilter;
if (shoppingAssigneeFilterSelect.value !== shoppingAssigneeFilter) shoppingAssigneeFilter = '';
const shoppingNoPhotoFilterInput = document.getElementById('shopping-no-photo-filter');
const shoppingTagCloud = document.getElementById('shopping-tag-cloud');
const shoppingListContent = document.getElementById('shopping-list-content');
const shoppingListEmptyState = document.getElementById('shopping-list-empty-state');
const shoppingSyncBtn = document.getElementById('shopping-sync-btn');
const shoppingSyncError = document.getElementById('shopping-sync-error');
const shoppingSquareRefreshBtn = document.getElementById('shopping-square-refresh-btn');
shoppingNoPhotoFilterInput.addEventListener('change', () => {
  shoppingNoPhotoOnly = shoppingNoPhotoFilterInput.checked;
  renderShoppingList();
});

shoppingSyncBtn.addEventListener('click', async () => {
  shoppingSyncError.style.display = 'none';
  shoppingSyncBtn.disabled = true;
  shoppingSyncBtn.textContent = 'Syncing...';

  try {
    const response = await fetch('/api/shopping-list-sync');
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
    shoppingRequests = data.requests;
    renderShoppingList();
  } catch (err) {
    shoppingSyncError.textContent = `Couldn't sync: ${err.message}`;
    shoppingSyncError.style.display = 'block';
  } finally {
    shoppingSyncBtn.disabled = false;
    shoppingSyncBtn.textContent = 'Sync from Google Form';
  }
});

shoppingSquareRefreshBtn.addEventListener('click', async () => {
  shoppingSyncError.style.display = 'none';
  shoppingSquareRefreshBtn.disabled = true;
  shoppingSquareRefreshBtn.textContent = 'Checking Square...';

  try {
    const response = await fetch('/api/refresh-square-payments');
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
    shoppingRequests = data.requests;
    renderShoppingList();
  } catch (err) {
    shoppingSyncError.textContent = `Couldn't check Square: ${err.message}`;
    shoppingSyncError.style.display = 'block';
  } finally {
    shoppingSquareRefreshBtn.disabled = false;
    shoppingSquareRefreshBtn.textContent = 'Refresh from Square';
  }
});


shoppingTagFilterInput.addEventListener('input', () => {
  shoppingTagFilter = shoppingTagFilterInput.value.trim().toLowerCase();
  renderShoppingList();
});

shoppingAssigneeFilterSelect.addEventListener('change', () => {
  shoppingAssigneeFilter = shoppingAssigneeFilterSelect.value;
  try {
    localStorage.setItem(ASSIGNEE_FILTER_KEY, shoppingAssigneeFilter);
  } catch {
    // not remembered - still works for this visit
  }
  renderShoppingList();
});

shoppingStatusFilterSelect.addEventListener('change', () => {
  shoppingStatusFilter = shoppingStatusFilterSelect.value;
  renderShoppingList();
});

shoppingDisplayCardBtn.addEventListener('click', () => {
  shoppingDisplay = 'card';
  shoppingDisplayCardBtn.classList.add('active');
  shoppingDisplayListBtn.classList.remove('active');
  renderShoppingList();
});

shoppingDisplayListBtn.addEventListener('click', () => {
  shoppingDisplay = 'list';
  shoppingDisplayListBtn.classList.add('active');
  shoppingDisplayCardBtn.classList.remove('active');
  renderShoppingList();
});

async function loadShoppingList() {
  try {
    const response = await fetch('/api/shopping-list');
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
    shoppingRequests = data.requests;
    applyLastMessages(data.lastMessages);
    renderShoppingList();
  } catch (err) {
    shoppingListEmptyState.textContent = `Couldn't load shopping list: ${err.message}`;
    shoppingListEmptyState.style.display = 'block';
  }
  loadUnassignedPhotos();
}

// Photos the shopper dropped into the shared Drive folder themselves (their
// own Google account, so no service-account storage-quota issue) that
// aren't linked to any request yet. Feeds the assign-photo picker shown
// directly on no-photo cards - silently does nothing if the feature isn't
// configured (GOOGLE_DRIVE_UPLOAD_FOLDER_ID not set).
async function loadUnassignedPhotos() {
  try {
    const response = await fetch('/api/shopping-list-photos');
    const data = await response.json();
    if (!response.ok) return;
    unassignedPhotos = data.photos || [];
    renderShoppingList();
  } catch {
    // ignored - see comment above
  }
}

// --- Live refresh ---
// Several people update the list from different phones at once, so each
// open copy quietly re-fetches the list and shows what changed. Polling
// rather than a push connection because Vercel's serverless functions can't
// hold one open. It only runs while this tab is visible and on screen, and
// stands down whenever someone is mid-edit so a refresh never wipes what
// they're typing or reverts a change that's still being saved.
//
// Every check costs server transfer on Vercel's free plan, so each one is a
// tiny fingerprint request, the full list is only downloaded when the
// fingerprint changed, and checking pauses after a few minutes of nobody
// touching the screen (it resumes on the next touch).
const SHOPPING_POLL_MS = 15000;
const SHOPPING_QUIET_MS = 4000;
const SHOPPING_IDLE_MS = 5 * 60 * 1000;
let lastShoppingInteraction = 0;
let lastUserActivity = Date.now();
let shoppingPollInFlight = false;
let shoppingListVersion = null;

['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach((type) => {
  document.addEventListener(type, () => {
    const wasIdle = Date.now() - lastUserActivity > SHOPPING_IDLE_MS;
    lastUserActivity = Date.now();
    if (wasIdle) pollShoppingList();
  }, { passive: true, capture: true });
});

['click', 'change', 'input'].forEach((type) => {
  shoppingListContent.addEventListener(type, () => { lastShoppingInteraction = Date.now(); }, true);
});

function shoppingListIsBusy() {
  const active = document.activeElement;
  const editingInList = active && shoppingListContent.contains(active) && active.matches('input, select, textarea');
  return Boolean(editingInList) || Date.now() - lastShoppingInteraction < SHOPPING_QUIET_MS;
}

async function pollShoppingList() {
  if (!appUnlocked || document.hidden || shoppingPollInFlight) return;
  if (tabs.shoppingList.view.classList.contains('hidden')) return;
  if (shoppingListIsBusy()) return;
  if (Date.now() - lastUserActivity > SHOPPING_IDLE_MS) return;

  shoppingPollInFlight = true;
  try {
    const checkResponse = await fetch('/api/shopping-list?check=1');
    if (!checkResponse.ok) return;
    const { version } = await checkResponse.json();
    if (version === shoppingListVersion) return;

    const response = await fetch('/api/shopping-list');
    if (!response.ok) return;
    const data = await response.json();
    // Someone may have started editing while the request was out.
    if (shoppingListIsBusy()) return;
    shoppingListVersion = version;
    const messagesChanged = JSON.stringify(data.lastMessages || {}) !== JSON.stringify(lastMessages);
    if (messagesChanged || JSON.stringify(data.requests) !== JSON.stringify(shoppingRequests)) {
      shoppingRequests = data.requests;
      applyLastMessages(data.lastMessages);
      renderShoppingList();
    }
  } catch {
    // transient network hiccup - the next tick tries again
  } finally {
    shoppingPollInFlight = false;
  }
}

setInterval(pollShoppingList, SHOPPING_POLL_MS);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  lastUserActivity = Date.now();
  pollShoppingList();
});

function renderTagCloud() {
  const allTags = [...new Set(shoppingRequests.flatMap((r) => r.tags))].sort();
  shoppingTagCloud.innerHTML = allTags.map((tag) => `
    <button type="button" class="tag-chip${shoppingTagFilter === tag.toLowerCase() ? ' active' : ''}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>
  `).join('');
}

shoppingTagCloud.addEventListener('click', (e) => {
  const chip = e.target.closest('.tag-chip');
  if (!chip) return;
  const tag = chip.dataset.tag.toLowerCase();
  shoppingTagFilter = shoppingTagFilter === tag ? '' : tag;
  shoppingTagFilterInput.value = shoppingTagFilter;
  renderShoppingList();
});

// Google Forms links to the customer's uploaded photo as a Drive "view"
// page, not a directly-renderable image URL. Google's unofficial hotlink
// thumbnail endpoints turned out to be unreliable in testing (429/404), so
// this goes through our own /api/drive-image proxy instead, which fetches
// the file via the real Drive API. Prefers the file ID already stored at
// import time; falls back to extracting one from the URL for older rows
// imported before that column existed.
// Pass preview=true for the small card thumbnails; the default is the full
// original (what a tapped photo opens). Originals are several MB each, so
// never use them for thumbnails - it burns through Vercel's transfer limit.
function referenceImageProxyUrl(req, preview = false) {
  const fileId = req.referenceImageFileId || (req.referenceImageUrl || '').match(/[-\w]{25,}/)?.[0];
  return fileId ? `/api/drive-image?fileId=${fileId}${preview ? '&size=thumb' : ''}` : null;
}

function statusOptionsHtml(req) {
  return `
    <option value="requested" ${req.status === 'requested' ? 'selected' : ''}>Requested</option>
    <option value="found" ${req.status === 'found' ? 'selected' : ''}>Found</option>
    <option value="messaged" ${req.status === 'messaged' ? 'selected' : ''}>Messaged</option>
    <option value="paid" ${req.status === 'paid' ? 'selected' : ''}>Paid</option>
  `;
}

function isFoundAndPriced(req) {
  return req.status === 'found' && req.price !== null && req.price !== undefined && req.price !== '';
}

// The form asks "Shipping": "National (US)" for US, otherwise the customer
// types where they are. A blank answer (a request from before the form
// asked) counts as US - nothing says otherwise. Anything else is
// international, and the typed text is the "from where".
const US_SHIPPING_RE = /\b(national|domestic|usa|united states)\b|\(us\)|^u\.?s\.?a?\.?$/i;

function isInternationalRequest(req) {
  const answer = (req.shippingDestination || '').trim();
  return Boolean(answer) && !US_SHIPPING_RE.test(answer);
}

// "International - Canada" / "Canada" -> "Canada"; a bare "International"
// -> '' (they didn't say where).
function internationalWhere(req) {
  return (req.shippingDestination || '')
    .trim()
    .replace(/^international\b[\s\-:,(]*/i, '')
    .replace(/\)\s*$/, '')
    .trim();
}

// Everything a customer has requested counts, not just what the current
// filter is showing - a filter hiding their one international item must not
// bring back US shipping options for them.
function customerInternationalInfo(customer) {
  const intl = shoppingRequests.filter((r) => r.customer === customer && isInternationalRequest(r));
  const places = [...new Set(intl.map(internationalWhere).filter(Boolean))];
  return { isInternational: intl.length > 0, places };
}

function internationalBadgeHtml(info) {
  if (!info.isInternational) return '';
  const where = info.places.length ? ` &middot; ${escapeHtml(info.places.join(', '))}` : '';
  return `<span class="intl-badge">International${where}</span>`;
}

function statusHighlightClass(req) {
  if (req.status === 'paid') return ' status-paid';
  if (isFoundAndPriced(req)) return ' found-priced';
  return '';
}

function priceInputHtml(req) {
  return `<input type="number" step="0.01" min="0" class="price-input" data-field="price" placeholder="Price" aria-label="Price for ${escapeHtml(req.item)}" value="${req.price === null || req.price === undefined ? '' : req.price}">`;
}

function requestRowHtml(req) {
  const details = `${escapeHtml(req.item)}${req.quantity > 1 ? ` x${req.quantity}` : ''}${req.size ? ` (${escapeHtml(req.size)})` : ''}`;
  const thumbUrl = referenceImageProxyUrl(req, true);
  const linkTarget = req.referenceImageUrl || referenceImageProxyUrl(req);
  const imageLink = linkTarget
    ? `<a href="${escapeHtml(linkTarget)}" target="_blank" rel="noopener">${
        thumbUrl
          ? `<img src="${escapeHtml(thumbUrl)}" loading="lazy" class="ref-thumb" alt="reference photo" onerror="this.replaceWith(Object.assign(document.createElement('span'),{textContent:'photo'}))">`
          : 'photo'
      }</a>`
    : '';
  return `
    <div class="shopping-request-row${statusHighlightClass(req)}" data-id="${req.id}">
      <div>${details}${imageLink ? ` &middot; ${imageLink}` : ''} ${isInternationalRequest(req) ? '<span class="intl-badge">INTL</span>' : ''}</div>
      <select data-field="status" aria-label="Status for ${escapeHtml(req.item)}">${statusOptionsHtml(req)}</select>
      <input type="text" class="tag-edit-input" data-field="customer" aria-label="Customer for ${escapeHtml(req.item)}" value="${escapeHtml(req.customer)}">
      ${priceInputHtml(req)}
      <button type="button" class="btn-delete-request" data-id="${req.id}" title="Delete">&times;</button>
    </div>
  `;
}

function requestCardHtml(req) {
  const details = `${escapeHtml(req.item)}${req.quantity > 1 ? ` x${req.quantity}` : ''}${req.size ? ` (${escapeHtml(req.size)})` : ''}`;
  const thumbUrl = referenceImageProxyUrl(req, true);
  const linkTarget = req.referenceImageUrl || referenceImageProxyUrl(req);
  const photo = thumbUrl
    ? `<img src="${escapeHtml(thumbUrl)}" loading="lazy" class="card-thumb" alt="reference photo" onerror="this.parentElement.classList.add('no-photo');this.replaceWith(Object.assign(document.createElement('span'),{textContent:'No photo'}))">`
    : '';
  const noPhotoContent = unassignedPhotos.length
    ? `
      <div class="assign-photo-picker">
        <p class="assign-photo-hint">Assign a photo:</p>
        <div class="assign-photo-thumbs">
          ${unassignedPhotos.map((p) => `
            <div class="assign-photo-option">
              <img src="/api/drive-image?fileId=${p.id}&size=thumb" loading="lazy" class="assign-photo-thumb" data-file-id="${p.id}" data-request-id="${req.id}" title="${escapeHtml(p.name)}" alt="${escapeHtml(p.name)}">
              <button type="button" class="btn-discard-photo" data-file-id="${p.id}" title="Remove - not needed as an option anymore">&times;</button>
            </div>
          `).join('')}
        </div>
      </div>
    `
    : 'No photo';
  const photoBlock = linkTarget
    ? `<a class="card-photo${photo ? '' : ' no-photo'}" href="${escapeHtml(linkTarget)}" target="_blank" rel="noopener">${photo || 'No photo'}</a>`
    : `<div class="card-photo no-photo">${noPhotoContent}</div>`;
  return `
    <div class="shopping-card${statusHighlightClass(req)}" data-id="${req.id}">
      <button type="button" class="btn-delete-request btn-delete-card" data-id="${req.id}" title="Delete">&times;</button>
      ${isInternationalRequest(req) ? '<span class="intl-card-flag" title="International">INTL</span>' : ''}
      ${photoBlock}
      <div class="card-body">
        <div class="card-item" title="${escapeHtml(req.item)}">${details}</div>
        <div class="card-footer">
          <select data-field="status" aria-label="Status for ${escapeHtml(req.item)}">${statusOptionsHtml(req)}</select>
          ${priceInputHtml(req)}
        </div>
      </div>
    </div>
  `;
}

// Per-customer UI state for the payment-link panel in the By Customer view -
// which items are checked, which shipping option is picked, and any
// generated link/error. Kept outside shoppingRequests since it's ephemeral
// UI state, not data to persist. Selection is seeded once per customer (to
// the items already found-and-priced, i.e. ready to send) and left alone on
// later re-renders so the shopper's own checkbox choices aren't reset every
// time something else on the page changes.
function getCustomerLinkState(customer, reqs) {
  if (!customerLinkState[customer]) {
    customerLinkState[customer] = {
      selected: new Set(reqs.filter(isFoundAndPriced).map((r) => r.id)),
      // How many of each item's requested quantity to actually include in
      // the link - defaults to the full amount, but the shopper may have
      // only found/bought some of them (e.g. 2 of 5 requested).
      quantities: new Map(reqs.map((r) => [r.id, r.quantity])),
      weight: 'normal',
      customShipping: '',
      linkUrl: null,
      warning: null,
      error: null,
      generating: false,
    };
  }
  return customerLinkState[customer];
}

// --- Text message to the customer ---
// "Send message" opens the phone's own Messages app with the customer's
// number and a ready-made text (found items, prices, payment link) - nothing
// is sent until the shopper hits Send there. On a computer, where there is no
// Messages app to open, it copies the text instead.
function cleanPhoneNumber(raw) {
  // Keep digits and a leading "+" (international), drop spaces/dashes/parens.
  const cleaned = (raw || '').trim().replace(/(?!^\+)\D/g, '');
  return cleaned.replace(/\D/g, '').length >= 7 ? cleaned : '';
}

function customerFirstName(customer) {
  return customer && customer !== 'Unknown' ? customer.trim().split(/\s+/)[0] : 'there';
}

function customerPhone(customer) {
  return cleanPhoneNumber(shoppingRequests.find((r) => r.customer === customer && r.contactPhone)?.contactPhone);
}

// What the generated link was built from, so the message never carries a
// link that no longer matches the items/shipping currently picked.
function linkSignature(customer) {
  const state = customerLinkState[customer];
  const ids = shoppingRequests
    .filter((r) => r.customer === customer && state.selected.has(r.id))
    .map((r) => `${r.id}x${state.quantities.get(r.id) ?? r.quantity}@${r.price}`)
    .sort();
  return `${ids.join(',')}|${state.weight}|${state.weight === 'custom' ? state.customShipping : ''}`;
}

function messageReadiness(customer) {
  const state = customerLinkState[customer];
  const selected = shoppingRequests.filter((r) => r.customer === customer && state.selected.has(r.id));
  if (!selected.length) return { ready: false, reason: 'Select at least one item above.' };
  if (selected.some((r) => r.price === null || r.price === undefined)) {
    return { ready: false, reason: 'Every selected item needs a price.' };
  }
  if (state.weight === 'custom') {
    const custom = parseFloat(state.customShipping);
    if (!(Number.isFinite(custom) && custom >= 0)) return { ready: false, reason: 'Enter a shipping amount.' };
  }
  const phone = customerPhone(customer);
  if (!phone) return { ready: false, reason: 'No phone number saved for this customer.' };
  return { ready: true, selected, phone };
}

function buildCustomerMessage(customer, selected, url) {
  const state = customerLinkState[customer];
  const firstName = customerFirstName(customer);
  const lines = selected.map((r) => {
    const qty = state.quantities.get(r.id) ?? r.quantity;
    return `• ${r.item}${qty > 1 ? ` x${qty}` : ''} is $${(r.price * qty).toFixed(2)}`;
  });
  return [
    `Hi ${firstName}, this is Orlando Park Shopper. I found your ${selected.length === 1 ? 'item' : 'items'}:`,
    '',
    ...lines,
    '',
    `Here is the payment link: ${url}`,
    'Let me know if you have any questions.',
  ].join('\n');
}

function messageButtonHtml(customer) {
  const state = customerLinkState[customer];
  const { ready, reason } = messageReadiness(customer);
  return `
    <button type="button" class="send-message-btn btn-full" ${ready && !state.generating ? '' : 'disabled'}>Send message</button>
    <p class="message-hint"${ready ? ' style="display:none;"' : ''}>${escapeHtml(reason || '')}</p>
    ${state.messageNote ? `<p class="message-note">${escapeHtml(state.messageNote)}</p>` : ''}
  `;
}

// Checkbox / shipping / price edits don't re-render the panel, so keep each
// button's greyed-out state in step with them.
function updateMessageButtons() {
  shoppingListContent.querySelectorAll('.shopping-group-payment').forEach((panel) => {
    const customer = panel.dataset.customer;
    if (!customerLinkState[customer]) return;
    const { ready, reason } = messageReadiness(customer);
    panel.querySelector('.send-message-btn').disabled = !ready || customerLinkState[customer].generating;
    const hint = panel.querySelector('.message-hint');
    hint.textContent = reason || '';
    hint.style.display = ready ? 'none' : '';
    panel.querySelector('.payment-toggle-summary').textContent = paymentSummary(customer);
  });
}

function isPhoneBrowser() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

async function sendCustomerMessage(customer) {
  const readiness = messageReadiness(customer);
  if (!readiness.ready) return;
  const state = customerLinkState[customer];

  // Ask before doing anything (including creating a Square link).
  if (!confirmTexting(customer, 'items')) return;

  if (!state.linkUrl || state.linkSignature !== linkSignature(customer)) {
    const created = await generatePaymentLink(customer);
    if (!created) return;
  }

  const body = buildCustomerMessage(customer, readiness.selected, state.linkUrl);
  logMessage(customer, 'items', body);
  if (isPhoneBrowser()) {
    window.location.href = `sms:${readiness.phone}?&body=${encodeURIComponent(body)}`;
  } else {
    await copyText(body);
    state.messageNote = 'Message copied - paste it into your texting app.';
    renderShoppingList();
  }
}

function customerPaymentPanelHtml(customer, reqs, idx) {
  const state = getCustomerLinkState(customer, reqs);
  const weightName = `link-weight-${idx}`;
  const intl = customerInternationalInfo(customer);

  // The flat Light/Normal/Heavy prices are US rates, so an international
  // customer only gets Already charged or Custom. Land on Custom if a US
  // tier was selected - it can't be left on one that's no longer offered.
  if (intl.isInternational && !['none', 'custom'].includes(state.weight)) {
    state.weight = 'custom';
  }

  const itemRows = reqs.map((r) => {
    const hasPrice = r.price !== null && r.price !== undefined;
    if (!state.quantities.has(r.id)) state.quantities.set(r.id, r.quantity);
    const qty = state.quantities.get(r.id);
    const qtyInput = r.quantity > 1
      ? `<input type="number" class="link-item-qty" min="1" max="${r.quantity}" step="1" value="${qty}" data-link-item="${r.id}" title="How many of the ${r.quantity} requested to include">`
      : '';
    return `
      <label class="link-item-row${hasPrice ? '' : ' no-price'}">
        <input type="checkbox" class="link-item-checkbox" data-link-item="${r.id}" ${state.selected.has(r.id) ? 'checked' : ''}>
        <span class="link-item-name">${escapeHtml(r.item)}${r.quantity > 1 ? ` <em>(of ${r.quantity})</em>` : ''}</span>
        ${qtyInput}
        <span class="link-item-price">${hasPrice ? formatMoney(r.price) : 'no price'}</span>
      </label>
    `;
  }).join('');

  const weightOption = (value, label, fee) => `
    <label class="weight-option">
      <input type="radio" name="${weightName}" value="${value}" ${state.weight === value ? 'checked' : ''}>
      <span>${label} <em>${fee}</em></span>
    </label>
  `;

  const open = Boolean(state.open);
  return `
    <div class="shopping-group-payment${open ? ' open' : ''}" data-customer="${escapeHtml(customer)}">
      <button type="button" class="payment-toggle" aria-expanded="${open}">
        <span class="payment-toggle-title">Payment link</span>
        <span class="payment-toggle-summary">${escapeHtml(paymentSummary(customer))}</span>
        <span class="payment-toggle-chevron" aria-hidden="true"></span>
      </button>
      <div class="payment-body"${open ? '' : ' hidden'}>
      <div class="link-item-list">${itemRows}</div>
      ${intl.isInternational ? `<p class="intl-notice">International shipping${intl.places.length ? ` to ${escapeHtml(intl.places.join(', '))}` : ''} - enter your own shipping price (Custom), or Already charged if it's covered.</p>` : ''}
      <div class="weight-options weight-options-compact">
        ${intl.isInternational ? '' : `
          ${weightOption('light', 'Light', '$7.75')}
          ${weightOption('normal', 'Normal', '$8.35')}
          ${weightOption('heavy', 'Heavy', '$9.86')}
        `}
        ${weightOption('none', 'Already charged', '$0')}
        <label class="weight-option">
          <input type="radio" name="${weightName}" value="custom" ${state.weight === 'custom' ? 'checked' : ''}>
          <span>Custom <em><input type="number" class="custom-shipping-input" min="0" step="0.01" placeholder="$0.00" aria-label="Custom shipping amount" value="${escapeHtml(String(state.customShipping))}"></em></span>
        </label>
      </div>
      <button type="button" class="btn-add btn-full generate-link-btn" ${state.generating ? 'disabled' : ''}>${state.generating ? 'Creating link...' : 'Generate payment link'}</button>
      ${messageButtonHtml(customer)}
      ${state.warning ? `<p class="payment-link-error">${escapeHtml(state.warning)}</p>` : ''}
      ${state.error ? `<p class="payment-link-error">${escapeHtml(state.error)}</p>` : ''}
      ${state.linkUrl ? `
        <div class="payment-link-result" style="display:flex;">
          <input type="text" class="generated-link-input" aria-label="Payment link" value="${escapeHtml(state.linkUrl)}" readonly>
          <button type="button" class="btn-copy copy-generated-link-btn">Copy link</button>
        </div>
      ` : ''}
      </div>
    </div>
  `;
}

// The one line a collapsed payment panel shows, so the list can be scanned
// without opening anything: what would be billed, or what's holding it up.
function paymentSummary(customer) {
  const state = customerLinkState[customer];
  const reqs = shoppingRequests.filter((r) => r.customer === customer);
  if (state.generating) return 'Creating link...';
  const selected = reqs.filter((r) => state.selected.has(r.id));
  const parts = [];
  if (state.linkUrl && state.linkSignature === linkSignature(customer)) parts.push('Link ready');
  if (selected.length) {
    const total = selected.reduce((sum, r) => sum + (r.price || 0) * (state.quantities.get(r.id) ?? r.quantity), 0);
    parts.push(`${selected.length} item${selected.length > 1 ? 's' : ''} · $${total.toFixed(2)}`);
  } else {
    const missing = reqs.filter((r) => r.price === null || r.price === undefined).length;
    parts.push(missing ? `${missing} need${missing > 1 ? '' : 's'} a price` : 'None selected');
  }
  return parts.join(' · ');
}

// Search matches the item and its hidden tags, plus whoever asked for it:
// name, phone, email, Instagram. A phone number is compared by digits only,
// since customers type theirs every which way - "(619)519-9130",
// "619-519-9130", "6195199130" - and a search for any of them should find
// the others.
function matchesShoppingSearch(r, query) {
  if (!query) return true;

  const text = [r.item, r.customer, r.contactEmail, r.contactInstagram, r.contactPhone, r.shippingDestination, r.assignee, ...r.tags]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(query));
  if (text) return true;

  const looksLikePhone = /^[\d\s().+-]+$/.test(query);
  const queryDigits = query.replace(/\D/g, '');
  if (!looksLikePhone || queryDigits.length < 3) return false;

  return [r.contactPhone, r.customer]
    .filter(Boolean)
    .some((value) => String(value).replace(/\D/g, '').includes(queryDigits));
}

// "Sam (21)" - each person's item count beside their name, so an uneven
// split is visible at a glance. Edits the existing options' text rather than
// rebuilding them, which would close the dropdown if it's open.
function updateAssigneeFilterCounts() {
  const counts = { [UNASSIGNED_FILTER]: 0 };
  ASSIGNEES.forEach((name) => { counts[name] = 0; });
  shoppingRequests.forEach((r) => {
    if (ASSIGNEES.includes(r.assignee)) counts[r.assignee] += 1;
    else counts[UNASSIGNED_FILTER] += 1;
  });
  [...shoppingAssigneeFilterSelect.options].forEach((option) => {
    if (!option.value) return;
    const label = option.value === UNASSIGNED_FILTER ? 'Unassigned' : option.value;
    option.textContent = `${label} (${counts[option.value]})`;
  });
}

// The person a customer's items belong to - they're always moved together,
// so normally everyone agrees; the most common wins if they ever don't.
function customerAssignee(customer) {
  const tally = {};
  shoppingRequests.forEach((r) => {
    if (r.customer === customer && ASSIGNEES.includes(r.assignee)) tally[r.assignee] = (tally[r.assignee] || 0) + 1;
  });
  return Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}

function assigneeSelectHtml(customer) {
  const current = customerAssignee(customer);
  return `
    <select class="assignee-select${current ? '' : ' unassigned'}" data-customer="${escapeHtml(customer)}" title="Who is working this customer's items" aria-label="Assigned to, for ${escapeHtml(customer)}">
      <option value=""${current ? '' : ' selected'}>Unassigned</option>
      ${ASSIGNEES.map((name) => `<option value="${name}"${current === name ? ' selected' : ''}>${name}</option>`).join('')}
    </select>
  `;
}

function renderShoppingList() {
  renderTagCloud();
  updateAssigneeFilterCounts();

  const filtered = shoppingRequests.filter((r) => {
    if (shoppingAssigneeFilter === UNASSIGNED_FILTER) {
      if (r.assignee) return false;
    } else if (shoppingAssigneeFilter && r.assignee !== shoppingAssigneeFilter) {
      return false;
    }
    if (shoppingStatusFilter && r.status !== shoppingStatusFilter) return false;
    if (shoppingNoPhotoOnly && (r.referenceImageFileId || r.referenceImageUrl)) return false;
    return matchesShoppingSearch(r, shoppingTagFilter);
  });

  shoppingListEmptyState.style.display = filtered.length ? 'none' : 'block';
  shoppingListEmptyState.textContent = shoppingRequests.length ? 'No requests match that filter.' : 'No requests yet - import your form responses above.';

  const isCard = shoppingDisplay === 'card';
  const renderItems = (reqs) => isCard
    ? `<div class="shopping-card-grid">${reqs.map(requestCardHtml).join('')}</div>`
    : reqs.map(requestRowHtml).join('');

  const byCustomer = new Map();
  filtered.forEach((r) => {
    if (!byCustomer.has(r.customer)) byCustomer.set(r.customer, []);
    byCustomer.get(r.customer).push(r);
  });

  shoppingListContent.innerHTML = [...byCustomer.entries()].map(([customer, reqs], idx) => `
    <div class="shopping-group">
      <div class="shopping-group-title">
        <span class="shopping-group-name">${escapeHtml(customer)} ${internationalBadgeHtml(customerInternationalInfo(customer))}${textedBadgeHtml(customer)}</span>
        <span class="shopping-group-meta">
          ${assigneeSelectHtml(customer)}
          <span class="count-badge">${reqs.length} item${reqs.length > 1 ? 's' : ''}</span>
        </span>
      </div>
      ${messageHistoryHtml(customer)}
      <div class="shopping-group-split">
        <div class="shopping-group-items">${renderItems(reqs)}</div>
        ${customerPaymentPanelHtml(customer, reqs, idx)}
      </div>
    </div>
  `).join('');
}

// "Texted by Sam . 2 hours ago" under the customer's name; tapping it shows
// every text that went out, with the wording.
function textedBadgeHtml(customer) {
  const last = latestMessageTo(customer);
  if (!last) return '';
  const open = Boolean(messageHistory[customerKey(customer)]?.open);
  return `<button type="button" class="texted-badge" data-customer="${escapeHtml(customer)}" aria-expanded="${open}">Texted by ${escapeHtml(last.by)} \u00b7 ${timeAgo(last.at)}</button>`;
}

function messageHistoryHtml(customer) {
  const history = messageHistory[customerKey(customer)];
  if (!history || !history.open) return '';
  let inner;
  if (history.loading) {
    inner = '<p class="message-history-note">Loading...</p>';
  } else if (history.error) {
    inner = `<p class="message-history-note">${escapeHtml(history.error)}</p>`;
  } else if (!history.items.length) {
    inner = '<p class="message-history-note">No texts logged yet.</p>';
  } else {
    inner = `<ul class="message-history-list">${history.items.map((m) => `
      <li>
        <div class="message-history-meta"><strong>${escapeHtml(m.sentBy)}</strong> \u00b7 ${timeAgo(m.at)} \u00b7 ${escapeHtml(MESSAGE_KIND_LABELS[m.kind] || m.kind)}</div>
        <pre class="message-history-body">${escapeHtml(m.body)}</pre>
      </li>`).join('')}</ul>`;
  }
  return `<div class="message-history">${inner}</div>`;
}

async function toggleMessageHistory(customer) {
  const key = customerKey(customer);
  const history = messageHistory[key] || (messageHistory[key] = { open: false, loading: false, items: [], error: null });
  history.open = !history.open;
  if (!history.open) {
    renderShoppingList();
    return;
  }
  history.loading = true;
  history.error = null;
  renderShoppingList();
  try {
    const response = await fetch(`/api/shopping-list?messages=${encodeURIComponent(customer)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'request failed');
    history.items = data.messages;
  } catch (err) {
    history.error = `Couldn't load the message history: ${err.message}`;
  } finally {
    history.loading = false;
    renderShoppingList();
  }
}

// Reassigning a customer moves all of their items to the new person at once.
shoppingListContent.addEventListener('change', async (e) => {
  const select = e.target.closest('.assignee-select');
  if (!select) return;

  const customer = select.dataset.customer;
  const person = select.value || null;
  const theirs = shoppingRequests.filter((r) => r.customer === customer);
  const previous = theirs.map((r) => r.assignee);

  theirs.forEach((r) => { r.assignee = person; });
  renderShoppingList();

  try {
    const response = await fetch('/api/shopping-list', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field: 'assignee', customer, value: person }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
  } catch (err) {
    theirs.forEach((r, i) => { r.assignee = previous[i]; });
    renderShoppingList();
    shoppingListEmptyState.textContent = `Couldn't reassign: ${err.message}`;
    shoppingListEmptyState.style.display = 'block';
  }
});

shoppingListContent.addEventListener('change', async (e) => {
  const field = e.target.dataset.field;
  if (!field) return;
  const id = Number(e.target.closest('[data-id]').dataset.id);
  const req = shoppingRequests.find((r) => r.id === id);
  if (!req) return;

  let value = field === 'tags'
    ? e.target.value.split(',').map((t) => t.trim()).filter(Boolean)
    : e.target.value;
  if (field === 'price') value = value === '' ? null : Number(value);

  const previousValue = req[field];
  req[field] = value;
  if (field === 'tags') renderTagCloud();
  if (field === 'price' || field === 'status') renderShoppingList();

  try {
    const response = await fetch('/api/shopping-list', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, field, value }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
  } catch (err) {
    req[field] = previousValue;
    renderShoppingList();
    shoppingListEmptyState.textContent = `Couldn't save change: ${err.message}`;
    shoppingListEmptyState.style.display = 'block';
  }
});

// Typing a custom amount selects Custom. Updates the radio in place rather
// than re-rendering, which would steal focus mid-typing.
shoppingListContent.addEventListener('input', (e) => {
  const input = e.target.closest('.custom-shipping-input');
  if (!input) return;
  const customer = input.closest('.shopping-group-payment').dataset.customer;
  const state = customerLinkState[customer];
  state.customShipping = input.value;
  state.weight = 'custom';
  input.closest('.weight-option').querySelector('input[type="radio"]').checked = true;
});

shoppingListContent.addEventListener('change', (e) => {
  const checkbox = e.target.closest('.link-item-checkbox');
  if (checkbox) {
    const customer = e.target.closest('.shopping-group-payment').dataset.customer;
    const state = customerLinkState[customer];
    const itemId = Number(checkbox.dataset.linkItem);
    const req = shoppingRequests.find((r) => r.id === itemId);

    if (checkbox.checked && (!req || req.price === null || req.price === undefined)) {
      checkbox.checked = false;
      state.warning = `Set a price for "${req ? req.item : 'that item'}" before including it.`;
      renderShoppingList();
      return;
    }

    if (checkbox.checked) state.selected.add(itemId);
    else state.selected.delete(itemId);
    state.warning = null;
    return;
  }

  const weightRadio = e.target.closest('.shopping-group-payment input[type="radio"]');
  if (weightRadio) {
    const customer = e.target.closest('.shopping-group-payment').dataset.customer;
    customerLinkState[customer].weight = weightRadio.value;
    return;
  }

  const qtyInput = e.target.closest('.link-item-qty');
  if (qtyInput) {
    const customer = e.target.closest('.shopping-group-payment').dataset.customer;
    const state = customerLinkState[customer];
    const itemId = Number(qtyInput.dataset.linkItem);
    const req = shoppingRequests.find((r) => r.id === itemId);
    const max = req ? req.quantity : Infinity;
    const clamped = Math.min(max, Math.max(1, Math.round(Number(qtyInput.value)) || 1));
    qtyInput.value = clamped;
    state.quantities.set(itemId, clamped);
  }
});

shoppingListContent.addEventListener('click', async (e) => {
  const textedBadge = e.target.closest('.texted-badge');
  if (textedBadge) {
    await toggleMessageHistory(textedBadge.dataset.customer);
    return;
  }

  const discardBtn = e.target.closest('.btn-discard-photo');
  if (discardBtn) {
    const fileId = discardBtn.dataset.fileId;
    discardBtn.disabled = true;
    try {
      const response = await fetch('/api/shopping-list-photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'discard', fileId }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
      }
      unassignedPhotos = unassignedPhotos.filter((p) => p.id !== fileId);
      renderShoppingList();
    } catch (err) {
      discardBtn.disabled = false;
      shoppingListEmptyState.textContent = `Couldn't remove photo: ${err.message}`;
      shoppingListEmptyState.style.display = 'block';
    }
    return;
  }

  const thumb = e.target.closest('.assign-photo-thumb');
  if (thumb) {
    const fileId = thumb.dataset.fileId;
    const requestId = Number(thumb.dataset.requestId);

    thumb.classList.add('assigning');
    try {
      const response = await fetch('/api/shopping-list-photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'assign', id: requestId, fileId }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
      }
      const req = shoppingRequests.find((r) => r.id === requestId);
      if (req) {
        req.referenceImageFileId = data.request.referenceImageFileId;
        req.referenceImageUrl = data.request.referenceImageUrl;
      }
      // Stays in unassignedPhotos on purpose - the same photo (e.g. a
      // generic "any keychain" reference) can be assigned to as many
      // no-photo cards as it applies to, not just the first one.
      renderShoppingList();
    } catch (err) {
      thumb.classList.remove('assigning');
      shoppingListEmptyState.textContent = `Couldn't assign photo: ${err.message}`;
      shoppingListEmptyState.style.display = 'block';
    }
    return;
  }

  const deleteBtn = e.target.closest('.btn-delete-request');
  if (deleteBtn) {
    const id = Number(deleteBtn.dataset.id);
    const req = shoppingRequests.find((r) => r.id === id);
    if (!req) return;
    if (!confirm(`Delete "${req.item}"${req.customer ? ` (${req.customer})` : ''}? This can't be undone. Finances data is not affected.`)) {
      return;
    }

    deleteBtn.disabled = true;
    try {
      const response = await fetch('/api/shopping-list', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
      }
      shoppingRequests = shoppingRequests.filter((r) => r.id !== id);
      renderShoppingList();
    } catch (err) {
      deleteBtn.disabled = false;
      shoppingListEmptyState.textContent = `Couldn't delete: ${err.message}`;
      shoppingListEmptyState.style.display = 'block';
    }
    return;
  }

  const copyGeneratedBtn = e.target.closest('.copy-generated-link-btn');
  if (copyGeneratedBtn) {
    const panel = e.target.closest('.shopping-group-payment');
    const input = panel.querySelector('.generated-link-input');
    if (input && input.value) {
      await copyText(input.value);
      copyGeneratedBtn.textContent = 'Copied!';
      setTimeout(() => { copyGeneratedBtn.textContent = 'Copy link'; }, 1500);
    }
    return;
  }

  // Opens/closes a customer's payment panel. The open state lives with the
  // customer's other panel state so a background refresh doesn't snap it shut.
  const paymentToggle = e.target.closest('.payment-toggle');
  if (paymentToggle) {
    const panel = paymentToggle.closest('.shopping-group-payment');
    const state = customerLinkState[panel.dataset.customer];
    state.open = !state.open;
    panel.classList.toggle('open', state.open);
    paymentToggle.setAttribute('aria-expanded', String(state.open));
    panel.querySelector('.payment-body').hidden = !state.open;
    return;
  }

  const messageBtn = e.target.closest('.send-message-btn');
  if (messageBtn) {
    await sendCustomerMessage(messageBtn.closest('.shopping-group-payment').dataset.customer);
    return;
  }

  const generateBtn = e.target.closest('.generate-link-btn');
  if (!generateBtn) return;

  await generatePaymentLink(e.target.closest('.shopping-group-payment').dataset.customer);
});

// Creates the Square payment link for the items currently ticked. Returns
// true when a link was made (and is now in the customer's state).
async function generatePaymentLink(customer) {
  const state = customerLinkState[customer];
  const selectedItems = shoppingRequests.filter((r) => r.customer === customer && state.selected.has(r.id));

  if (!selectedItems.length) {
    state.error = 'Select at least one item to include.';
    renderShoppingList();
    return false;
  }
  const missingPrice = selectedItems.find((r) => r.price === null || r.price === undefined);
  if (missingPrice) {
    state.error = `"${missingPrice.item}" needs a price before generating a link.`;
    renderShoppingList();
    return false;
  }
  const customShipping = parseFloat(state.customShipping);
  if (state.weight === 'custom' && !(Number.isFinite(customShipping) && customShipping >= 0)) {
    state.error = 'Enter a shipping amount for Custom (use 0 for free shipping).';
    renderShoppingList();
    return false;
  }

  state.error = null;
  state.warning = null;
  state.messageNote = null;
  state.linkUrl = null;
  state.generating = true;
  const signature = linkSignature(customer);
  renderShoppingList();

  try {
    const response = await fetch('/api/create-payment-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: selectedItems.map((r) => ({ name: r.item, price: r.price, quantity: state.quantities.get(r.id) ?? r.quantity })),
        packageWeight: state.weight,
        customShipping: state.weight === 'custom' ? customShipping : undefined,
      }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error));
    }
    state.linkUrl = data.url;
    state.linkSignature = signature;

    // Tag every included item with this order's id so "Refresh from Square"
    // can later look up its payment status and mark them paid automatically.
    // Best-effort: if a tag fails to save, the link is still valid and
    // already shown - that item just won't auto-update from a refresh.
    if (data.orderId) {
      await Promise.all(selectedItems.map(async (r) => {
        try {
          await fetch('/api/shopping-list', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: r.id, field: 'squareOrderId', value: data.orderId }),
          });
          r.squareOrderId = data.orderId;
        } catch {
          // ignored - see comment above
        }
      }));
    }
  } catch (err) {
    state.error = `Couldn't create payment link: ${err.message}`;
  } finally {
    state.generating = false;
    renderShoppingList();
  }
  return Boolean(state.linkUrl);
}

// Ticking items, picking shipping or typing a price changes whether the
// message button is allowed - none of those re-render the panel.
['change', 'input'].forEach((type) => {
  shoppingListContent.addEventListener(type, updateMessageButtons);
});

// --- Lock screen ---
// The app shows nothing until this phone has the team passcode (checked by
// the server, which also refuses every data request without it) and knows
// which of the three people is using it.
const USER_KEY = 'parkShopperUser';
const gateEl = document.getElementById('gate');
const gatePasscodeForm = document.getElementById('gate-passcode-form');
const gatePasscodeInput = document.getElementById('gate-passcode');
const gateSubmit = document.getElementById('gate-submit');
const gateError = document.getElementById('gate-error');
const gateWho = document.getElementById('gate-who');
const gateWhoButtons = document.getElementById('gate-who-buttons');
const gateLockBtn = document.getElementById('gate-lock');
const gateCancelBtn = document.getElementById('gate-cancel');
const gateChecking = document.getElementById('gate-checking');
const userChip = document.getElementById('user-chip');
let appUnlocked = false;
let appStarted = false;
let gateOpenedFromChip = false;

let sessionUser = '';

function rememberedUser() {
  try {
    const name = localStorage.getItem(USER_KEY);
    if (ASSIGNEES.includes(name)) return name;
  } catch {
    // storage blocked - fall back to who was picked during this visit
  }
  return sessionUser;
}

function rememberUser(name) {
  sessionUser = name;
  try {
    localStorage.setItem(USER_KEY, name);
  } catch {
    // storage blocked (private mode) - it will ask again next time
  }
}

function showGateStep(step, message) {
  document.body.classList.add('locked');
  gatePasscodeForm.hidden = step !== 'passcode';
  gateWho.hidden = step !== 'who';
  gateChecking.hidden = step !== 'checking';
  gateError.hidden = !message;
  gateError.textContent = message || '';
  gateLockBtn.hidden = gateCancelBtn.hidden = !(step === 'who' && gateOpenedFromChip);
  if (step === 'passcode') {
    gatePasscodeInput.value = '';
    gatePasscodeInput.focus();
  }
}

function updateUserChip() {
  const name = rememberedUser();
  userChip.hidden = !name;
  userChip.textContent = name;
  userChip.setAttribute('aria-label', `Signed in as ${name}. Change who is using this phone, or lock the app.`);
}

function unlockApp() {
  appUnlocked = true;
  gateOpenedFromChip = false;
  document.body.classList.remove('locked');
  updateUserChip();
  if (!appStarted) {
    appStarted = true;
    render();
    loadFinanceRows();
  }
}

// Passcode accepted (or already accepted): ask who this is if the phone
// doesn't know yet.
function afterPasscode() {
  if (rememberedUser()) {
    unlockApp();
  } else {
    gateOpenedFromChip = false;
    showGateStep('who');
  }
}

function relockApp() {
  if (!appUnlocked) return;
  appUnlocked = false;
  gateOpenedFromChip = false;
  showGateStep('passcode', 'Please enter the team passcode again.');
}

async function checkSession() {
  showGateStep('checking');
  try {
    const response = await fetch('/api/session');
    const data = await response.json();
    if (!data.configured) {
      showGateStep('passcode', "The team passcode hasn't been set up on the server yet.");
    } else if (data.authenticated) {
      afterPasscode();
    } else {
      showGateStep('passcode');
    }
  } catch {
    showGateStep('passcode', "Couldn't reach the server. Check your connection and try again.");
  }
}

gatePasscodeForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const passcode = gatePasscodeInput.value.trim();
  if (!passcode) return;

  gateSubmit.disabled = true;
  gateSubmit.textContent = 'Checking...';
  try {
    const response = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      afterPasscode();
    } else if (response.status === 429 || response.status === 503) {
      showGateStep('passcode', data.error);
    } else {
      showGateStep('passcode', "That passcode didn't work. Try again.");
    }
  } catch {
    showGateStep('passcode', "Couldn't reach the server. Check your connection and try again.");
  } finally {
    gateSubmit.disabled = false;
    gateSubmit.textContent = 'Unlock';
  }
});

ASSIGNEES.forEach((name) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gate-who-btn';
  button.textContent = name;
  button.addEventListener('click', () => {
    rememberUser(name);
    unlockApp();
  });
  gateWhoButtons.appendChild(button);
});

userChip.addEventListener('click', () => {
  gateOpenedFromChip = true;
  showGateStep('who');
});

gateCancelBtn.addEventListener('click', unlockApp);

// Locking reloads the page too, so no customer details are left in memory.
gateLockBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/session', { method: 'DELETE' });
  } finally {
    location.reload();
  }
});

checkSession();
