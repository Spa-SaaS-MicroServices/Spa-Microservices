const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateInvoice, InvoiceRuleError, MAX_VND } = require('../dist/domain/invoice');

const done = (id, unitPrice) => ({
  appointmentItemId: `75000000-0000-4000-8000-0000000009${id}`,
  serviceName: 'Massage thư giãn',
  unitPrice,
  status: 'DONE',
});

function assertRule(fn, code) {
  assert.throws(fn, (error) => error instanceof InvoiceRuleError && error.code === code);
}

test('BR16: 500.000 đ with VAT 8% gives 40.000 tax and 540.000 due, no deposit', () => {
  const invoice = calculateInvoice([done(10, 500000)], 0.08);
  assert.deepEqual(
    {
      subtotal: invoice.subtotal,
      taxAmount: invoice.taxAmount,
      total: invoice.total,
      depositApplied: invoice.depositApplied,
      amountDue: invoice.amountDue,
      settledOnCreate: invoice.settledOnCreate,
    },
    {
      subtotal: 500000,
      taxAmount: 40000,
      total: 540000,
      depositApplied: 0,
      amountDue: 540000,
      settledOnCreate: false,
    },
  );
  assert.deepEqual(invoice.lines, [
    {
      appointmentItemId: done(10, 0).appointmentItemId,
      serviceName: 'Massage thư giãn',
      quantity: 1,
      unitPrice: 500000,
      lineTotal: 500000,
    },
  ]);
});

test('only DONE items are billed; cancelled items never reach the invoice', () => {
  const invoice = calculateInvoice(
    [done(11, 500000), { ...done(12, 300000), status: 'CANCELLED' }],
    0.08,
  );
  assert.equal(invoice.lines.length, 1);
  assert.equal(invoice.subtotal, 500000);
  assert.equal(invoice.total, 540000);
});

test('tax rounds half-up on the subtotal like Postgres round(numeric)', () => {
  // 12.345 * 0.1 = 1234.5 -> 1235; 12.344 * 0.1 = 1234.4 -> 1234
  assert.equal(calculateInvoice([done(13, 12345)], 0.1).taxAmount, 1235);
  assert.equal(calculateInvoice([done(14, 12344)], 0.1).taxAmount, 1234);
  // Rate with 4 decimals: 333 * 0.0725 = 24.1425 -> 24
  assert.equal(calculateInvoice([done(15, 333)], 0.0725).taxAmount, 24);
  // 5000 * 0.0003 = 1.5 exactly -> 2 in Postgres, but JS float gives 1.4999999999999998 -> 1.
  // Basis-point integer math must agree with the DB CHECK, not with float Math.round.
  assert.equal(calculateInvoice([done(16, 5000)], 0.0003).taxAmount, 2);
});

test('BR17: zero-total invoice is settled on creation', () => {
  const invoice = calculateInvoice([done(17, 0)], 0.08);
  assert.equal(invoice.total, 0);
  assert.equal(invoice.amountDue, 0);
  assert.equal(invoice.settledOnCreate, true);
});

test('result does not share or mutate the caller snapshot', () => {
  const items = Object.freeze([Object.freeze(done(18, 500000))]);
  const invoice = calculateInvoice(items, 0.08);
  assert.notEqual(invoice.lines[0], items[0]);
  assert.equal(items[0].unitPrice, 500000);
});

test('reject snapshots that cannot become a valid invoice', () => {
  assertRule(() => calculateInvoice([], 0.08), 'INVOICE_NO_DONE_ITEM');
  assertRule(
    () => calculateInvoice([{ ...done(19, 500000), status: 'IN_PROGRESS' }], 0.08),
    'INVOICE_NO_DONE_ITEM',
  );
  assertRule(() => calculateInvoice([done(20, 1.5)], 0.08), 'INVOICE_INVALID_PRICE');
  assertRule(() => calculateInvoice([done(21, -1)], 0.08), 'INVOICE_INVALID_PRICE');
  assertRule(() => calculateInvoice([done(22, MAX_VND + 1)], 0.08), 'INVOICE_INVALID_PRICE');
  assertRule(
    () => calculateInvoice([done(23, 100), done(23, 200)], 0.08),
    'INVOICE_DUPLICATE_ITEM',
  );
  for (const rate of [-0.01, 1.01, 0.00001, Number.NaN]) {
    assertRule(() => calculateInvoice([done(24, 100)], rate), 'INVOICE_INVALID_TAX_RATE');
  }
});

test('service names the invoice table cannot store are a rule error, not a DB failure', () => {
  for (const serviceName of ['', '   ', 'x'.repeat(121), 'Massage\u0000']) {
    assertRule(
      () => calculateInvoice([{ ...done(29, 100), serviceName }], 0.08),
      'INVOICE_INVALID_SERVICE_NAME',
    );
  }
  assert.equal(
    calculateInvoice([{ ...done(30, 100), serviceName: 'x'.repeat(120) }], 0).total,
    100,
  );
});

test('totals above the contract maximum are rejected instead of truncated', () => {
  const items = [done(25, MAX_VND), done(26, 1)];
  assertRule(() => calculateInvoice(items, 0), 'INVOICE_AMOUNT_OUT_OF_RANGE');
  assertRule(() => calculateInvoice([done(27, MAX_VND)], 0.08), 'INVOICE_AMOUNT_OUT_OF_RANGE');
  assert.equal(calculateInvoice([done(28, MAX_VND)], 0).total, MAX_VND);
});
