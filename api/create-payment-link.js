const { randomUUID } = require('node:crypto');
const { SQUARE_VERSION, getSquareConfig } = require('./_square');
const { requireAuth } = require('./_auth');

const TAX_RATE = '6.5';
const FEE_LOW_CENTS = 300;
const FEE_HIGH_CENTS = 500;
const FEE_THRESHOLD_CENTS = 2500;
const FEE_PREMIUM_CENTS = 1000;
const FEE_PREMIUM_THRESHOLD_CENTS = 10000;
const SHIPPING_FEE_CENTS = { light: 775, normal: 835, heavy: 986, none: 0 };

module.exports = async (req, res) => {
  if (!requireAuth(req, res)) return;

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const { items, packageWeight, customShipping } = req.body || {};

  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: 'items is required and must be a non-empty array' });
    return;
  }

  let shippingCents = SHIPPING_FEE_CENTS[packageWeight];
  if (packageWeight === 'custom') {
    const dollars = Number(customShipping);
    if (customShipping === '' || customShipping === null || customShipping === undefined || !Number.isFinite(dollars) || dollars < 0) {
      res.status(400).json({ error: 'customShipping must be a number of dollars, 0 or more' });
      return;
    }
    shippingCents = Math.round(dollars * 100);
  }
  if (shippingCents === undefined) {
    res.status(400).json({ error: 'packageWeight must be one of: light, normal, heavy, none, custom' });
    return;
  }

  const { accessToken, locationId, baseUrl } = getSquareConfig();
  if (!accessToken || !locationId) {
    res.status(500).json({ error: 'Square credentials are not configured on the server' });
    return;
  }

  const taxUid = 'sales-tax';
  const lineItems = [];

  for (const item of items) {
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const price = Number(item.price);
    const quantity = Number.isInteger(item.quantity) ? item.quantity : parseInt(item.quantity, 10) || 1;
    if (!name || !Number.isFinite(price) || price < 0 || !Number.isInteger(quantity) || quantity < 1) {
      res.status(400).json({ error: `Invalid item: ${JSON.stringify(item)}` });
      return;
    }

    // Fee is per unit (one shopping trip per item), so its thresholds
    // ($25, $100) check the unit price, then scale by quantity - same math
    // as app.js.
    const priceCents = Math.round(price * 100);
    let feeCentsPerUnit;
    if (priceCents >= FEE_PREMIUM_THRESHOLD_CENTS) feeCentsPerUnit = FEE_PREMIUM_CENTS;
    else if (priceCents < FEE_THRESHOLD_CENTS) feeCentsPerUnit = FEE_LOW_CENTS;
    else feeCentsPerUnit = FEE_HIGH_CENTS;

    lineItems.push({
      name,
      quantity: String(quantity),
      base_price_money: { amount: priceCents, currency: 'USD' },
      applied_taxes: [{ tax_uid: taxUid }],
    });
    lineItems.push({
      name: `${name} - shopper fee`,
      quantity: String(quantity),
      base_price_money: { amount: feeCentsPerUnit, currency: 'USD' },
    });
  }

  const requestBody = {
    idempotency_key: randomUUID(),
    order: {
      location_id: locationId,
      line_items: lineItems,
      taxes: [{ uid: taxUid, name: 'Sales Tax', percentage: TAX_RATE, scope: 'LINE_ITEM' }],
      metadata: { source: 'park-shopper-app' },
    },
    checkout_options: {
      ask_for_shipping_address: true,
      // Always send a flat shipping_fee, even at $0 - omitting it entirely
      // let Square fall back to computing/offering its own shipping method
      // and rate (e.g. a real carrier rate) instead of charging nothing.
      shipping_fee: {
        name: 'Shipping',
        charge: { amount: shippingCents, currency: 'USD' },
      },
      // Percentages/custom-amount behavior isn't controllable per-request -
      // it's an account-wide setting (Square Dashboard > Payments & orders >
      // Payment links > Settings > General > Tip options).
      allow_tipping: true,
      // Square's boolean fields default to false when omitted, so leaving
      // this out entirely was silently disabling Afterpay/Cash App/Apple
      // Pay/Google Pay on every link this app created (manually-created
      // links don't go through this field at all, hence the difference).
      accepted_payment_methods: {
        apple_pay: true,
        google_pay: true,
        cash_app_pay: true,
        afterpay_clearpay: true,
      },
    },
  };

  try {
    const squareRes = await fetch(`${baseUrl}/v2/online-checkout/payment-links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${accessToken}`,
        'Square-Version': SQUARE_VERSION,
      },
      body: JSON.stringify(requestBody),
    });

    const data = await squareRes.json();

    if (!squareRes.ok) {
      const message = Array.isArray(data.errors)
        ? data.errors.map((e) => e.detail).join('; ')
        : JSON.stringify(data);
      res.status(squareRes.status).json({ error: message });
      return;
    }

    res.status(200).json({ url: data.payment_link.url, orderId: data.payment_link.order_id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
