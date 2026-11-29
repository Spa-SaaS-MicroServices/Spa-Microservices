// The runtime parser is hand-written (ajv is only a root devDependency). This suite proves
// it accepts/rejects exactly like the frozen JSON Schema in events.md on realistic inputs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const { parseCompletedEvent } = require('../dist/application/completed-event');

const FIXTURES = join(__dirname, 'fixtures', 'events');
const EVENTS_MD = join(__dirname, '..', '..', '..', 'docs', 'contracts', 'events.md');
const schema = JSON.parse(readFileSync(EVENTS_MD, 'utf8').match(/```json\s*\n([\s\S]*?)\n```/)[1]);
const ajv = new Ajv({ allErrors: true, strict: false, multipleOfPrecision: 8 });
addFormats(ajv);
const validate = ajv.compile(schema);
const base = JSON.parse(readFileSync(join(FIXTURES, 'completed-500k.json'), 'utf8'));
const clone = (value) => JSON.parse(JSON.stringify(value));

function mutate(path, change) {
  const copy = clone(base);
  const keys = path.split('.');
  let target = copy;
  for (const key of keys.slice(0, -1)) target = target[key];
  change(target, keys.at(-1));
  return copy;
}
const set = (path, value) => mutate(path, (o, k) => (o[k] = value));
const drop = (path) => mutate(path, (o, k) => delete o[k]);

const variants = {
  ...Object.fromEntries(
    readdirSync(FIXTURES)
      .filter((n) => n !== 'cases.json')
      .map((n) => [n, JSON.parse(readFileSync(join(FIXTURES, n), 'utf8'))]),
  ),
  'extra envelope field': set('extra', 1),
  'missing requestId': drop('requestId'),
  'eventId not uuid': set('eventId', 'not-a-uuid'),
  'aggregateVersion 0': set('aggregateVersion', 0),
  'aggregateVersion float': set('aggregateVersion', 1.5),
  'occurredAt not date-time': set('occurredAt', '2026-11-16'),
  'payload extra field': set('payload.extra', true),
  'payload missing actorId': drop('payload.actorId'),
  'appointment extra field': set('payload.appointment.extra', 1),
  'appointment missing note': drop('payload.appointment.note'),
  'customerEmail invalid': set('payload.appointment.customerEmail', 'not-an-email'),
  'customerEmail null': set('payload.appointment.customerEmail', null),
  'status unknown': set('payload.appointment.status', 'DONE'),
  'items empty': set('payload.appointment.items', []),
  'depositMode FULL': set('payload.appointment.depositMode', 'FULL'),
  'depositAmount 1': set('payload.appointment.depositAmount', 1),
  'taxRate above 1': set('payload.appointment.taxRate', 1.5),
  'taxRate 5 decimals': set('payload.appointment.taxRate', 0.08001),
  'taxRate string': set('payload.appointment.taxRate', '0.08'),
  'note number': set('payload.appointment.note', 5),
  'version 0': set('payload.appointment.version', 0),
  'item extra field': set('payload.appointment.items.0.extra', 1),
  'item missing staffName': drop('payload.appointment.items.0.staffName'),
  'item unitPrice negative': set('payload.appointment.items.0.unitPrice', -1),
  'item unitPrice float': set('payload.appointment.items.0.unitPrice', 1.5),
  'item unitPrice above max': set('payload.appointment.items.0.unitPrice', 1000000000),
  'item resourceIds not uuid': set('payload.appointment.items.0.resourceIds', ['x']),
  'item status unknown': set('payload.appointment.items.0.status', 'PAID'),
  'item rate null': set('payload.appointment.items.0.staffCommissionRate', null),
  'item rate above 1': set('payload.appointment.items.0.serviceCommissionRate', 2),
  'payload not object': set('payload', []),
  'envelope null': null,
  'envelope array': [],
  'other event type': set('type', 'appointment.created.v1'),
};

test('parser agrees with the events.md JSON Schema on fixtures and mutations', () => {
  for (const [name, input] of Object.entries(variants)) {
    const expected = validate(input) && input.type === 'appointment.completed.v1';
    assert.equal(parseCompletedEvent(input).ok, expected, name);
  }
});

test('valid event is returned as a typed snapshot', () => {
  const result = parseCompletedEvent(clone(base));
  assert.equal(result.ok, true);
  assert.equal(result.event.payload.appointment.items[0].unitPrice, 500000);
});

test('rejected event exposes eventId only when it is a valid uuid', () => {
  assert.deepEqual(parseCompletedEvent(set('schemaVersion', 2)), {
    ok: false,
    eventId: base.eventId,
    type: base.type,
  });
  assert.deepEqual(parseCompletedEvent(set('eventId', 'x')), {
    ok: false,
    eventId: null,
    type: base.type,
  });
  assert.deepEqual(parseCompletedEvent(null), { ok: false, eventId: null, type: 'unknown' });
});

test('all four-decimal rates survive event parsing without binary division errors', () => {
  for (let units = 0; units <= 10000; units++) {
    const event = clone(base);
    const rate = units / 10000;
    event.payload.appointment.taxRate = rate;
    event.payload.appointment.items[0].serviceCommissionRate = rate;
    event.payload.appointment.items[0].staffCommissionRate = rate;
    assert.equal(parseCompletedEvent(event).ok, true, `four-decimal rate ${rate}`);
  }
  for (const rate of [0.00001, 0.08001, -0.0001, 1.0001, NaN, Infinity])
    assert.equal(parseCompletedEvent(set('payload.appointment.taxRate', rate)).ok, false);
});
