const assert = require('node:assert/strict');
const test = require('node:test');
const coupons = require('../lib/coupons');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function bill(items, coupon = '') {
  const db = { nextOrderId: 1001, orders: [] };
  orders.add(db, {
    ...pricing.computeTotals(items, coupon),
    date: '2026-01-15',
    items,
    coupon
  });
  return orders.get(db, 1001);
}

test('prints the billed total and post-discount GST for a mixed-HSN order', () => {
  const order = bill([
    { name: 'Rice', hsn: '1006', price: 100, qty: 2 },
    { name: 'Ghee', hsn: '0405', price: 100, qty: 1 },
    { name: 'Tea', hsn: '0902', price: 100, qty: 1 }
  ], 'FLAT50');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.total, 385);
  assert.equal(order.tax, 35);
  assert.equal(figures.total, order.total, 'invoice total must match the billed total');
  assert.equal(figures.tax, order.tax);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [5, 8.75], [12, 10.50], [18, 15.75]
  ]);

  const html = invoice.render(order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹35\.00<\/td>/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹385\.00<\/td>/);
});

test('an order at the default GST rate without a coupon matches its printed invoice', () => {
  const order = bill([{ name: 'Tea', hsn: '0902', price: 10.50, qty: 1 }]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 1.89);
  assert.equal(order.total, 12.39);
  assert.deepEqual(figures, {
    subtotal: 10.50,
    discount: 0,
    tax: 1.89,
    cgst: 0.95,
    sgst: 0.94,
    total: 12.39,
    rows: [{
      name: 'Tea', sku: '-', hsn: '0902', qty: 1, price: 10.50,
      gstPercent: 18, line: 10.50, lineTax: 1.89
    }]
  });

  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">₹12\.39<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('uses the billed HSN rates on an order without a coupon', () => {
  const order = bill([
    { name: 'Rice', hsn: '1006', price: 100, qty: 2 },
    { name: 'Ghee', hsn: '0405', price: 100, qty: 1 },
    { name: 'Tea', hsn: '0902', price: 100, qty: 1 }
  ]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.subtotal, 400);
  assert.equal(order.tax, 40);
  assert.equal(order.total, 440);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [5, 10], [12, 12], [18, 18]
  ]);
  assert.equal(figures.tax, 40);
  assert.equal(figures.cgst, 20);
  assert.equal(figures.sgst, 20);
  assert.equal(figures.total, 440);

  const html = invoice.render(order);
  assert.match(html, /5%<\/td><td class="r">₹10\.00<\/td>/);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹40\.00<\/td>/);
  assert.doesNotMatch(html, /<td>(?:CGST|SGST)<\/td>/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹440\.00<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('honours the percent coupon cap and calculates GST on the discounted amount', () => {
  const order = bill([
    { name: 'Rice', price: 1000, qty: 1, gstRate: 5 },
    { name: 'Ghee', price: 1000, qty: 1, gstRate: 12 }
  ], 'SAVE10');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 150);
  assert.equal(order.tax, 157.25);
  assert.equal(order.total, 2007.25);
  assert.deepEqual(figures.rows.map(row => row.lineTax), [46.25, 111]);
  assert.equal(figures.discount, 150);
  assert.equal(figures.tax, 157.25);
  assert.equal(figures.total, 2007.25);

  const html = invoice.render(order);
  assert.match(html, /Coupon Discount \(SAVE10\)<\/td><td[^>]*>-₹150\.00<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('calculates GST after applying a flat coupon', () => {
  const order = bill([{ name: 'Tea', hsn: '0902', price: 300, qty: 1 }], 'FLAT50');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 50);
  assert.equal(order.tax, 45);
  assert.equal(order.total, 295);
  assert.equal(figures.discount, 50);
  assert.equal(figures.tax, 45);
  assert.equal(figures.total, 295);
});

test('preserves a zero billed discount for expired and below-minimum coupon codes', () => {
  const expiredOrder = bill([{ name: 'Tea', price: 1000, qty: 1 }]);
  const belowMinimumOrder = bill([{ name: 'Tea', price: 100, qty: 1 }]);

  assert.equal(coupons.validate('DIWALI20', expiredOrder.subtotal).valid, false);
  assert.equal(coupons.validate('FLAT50', belowMinimumOrder.subtotal).valid, false);

  const expired = invoice.computeInvoiceFigures({ ...expiredOrder, coupon: 'DIWALI20' });
  assert.equal(expired.discount, 0);
  assert.equal(expired.total, 1180);

  const belowMinimum = invoice.computeInvoiceFigures({ ...belowMinimumOrder, coupon: 'FLAT50' });
  assert.equal(belowMinimum.discount, 0);
  assert.equal(belowMinimum.total, 118);
});

test('preserves the billed discount and GST after a coupon expires', () => {
  const order = {
    ...bill([{ name: 'Tea', hsn: '0902', price: 1000, qty: 1 }]),
    coupon: 'DIWALI20',
    discount: 200,
    tax: 144,
    total: 944
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.discount, 200);
  assert.equal(figures.rows[0].lineTax, 144);
  assert.equal(figures.tax, 144);
  assert.equal(figures.total, 944);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('interprets saved zero and decimal GST rates the same way as checkout', () => {
  const order = bill([
    { name: 'Zero rate', price: 100, qty: 1, gstRate: 0 },
    { name: 'Decimal rate', price: 100, qty: 1, gstRate: 0.05 }
  ]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 5);
  assert.equal(order.total, 205);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [0, 0], [5, 5]
  ]);
  assert.equal(figures.tax, 5);
  assert.equal(figures.total, 205);
});

test('sums rounded line GST and splits the resulting total as checkout does', () => {
  const order = bill([
    { name: 'First item', price: 0.04, qty: 1 },
    { name: 'Second item', price: 0.04, qty: 1 },
    { name: 'Third item', price: 0.04, qty: 1 }
  ]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 0.03);
  assert.equal(order.total, 0.15);
  assert.deepEqual(figures.rows.map(row => row.lineTax), [0.01, 0.01, 0.01]);
  assert.equal(figures.tax, 0.03);
  assert.equal(figures.cgst, 0.02);
  assert.equal(figures.sgst, 0.01);
  assert.equal(figures.total, 0.15);
});

test('reconciles both GST and the grand total for an uncapped percent discount', () => {
  const order = bill([{ name: 'Tea', hsn: '0902', price: 600, qty: 1 }], 'SAVE10');
  const report = reports.getGstReconciliation({ orders: [order] });

  assert.deepEqual(report, {
    totalChecked: 1,
    mismatchCount: 0,
    totalDelta: 0,
    rows: [{
      orderId: 1001,
      date: '2026-01-15',
      customer: 'Walk-in',
      coupon: 'SAVE10',
      ledgerSubtotal: 600,
      ledgerDiscount: 60,
      ledgerTax: 97.20,
      ledgerTotal: 637.20,
      invoiceDiscount: 60,
      invoiceTax: 97.20,
      invoiceTotal: 637.20,
      delta: 0,
      matched: true
    }]
  });

  const html = invoice.render(order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹97\.20<\/td>/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹637\.20<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});
