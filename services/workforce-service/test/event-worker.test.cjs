const assert = require('node:assert/strict');
const test = require('node:test');
const { ItemCompletedConsumer } = require('../dist/application/item-completed');
const { processWorkforceJob } = require('../dist/infrastructure/event-worker');
const fixture = require('./fixtures/item-completed.json');

test('a processing failure is retried and quarantined on the last attempt with the original ID', async () => {
  const letters = [];
  const error = new Error('test database unavailable');
  const consumer = new ItemCompletedConsumer({
    async recordCompletion() {
      throw error;
    },
  });
  const ledger = {
    async quarantine(letter) {
      letters.push(letter);
    },
  };
  const job = { name: fixture.type, data: fixture, opts: { attempts: 5 } };
  await assert.rejects(processWorkforceJob(consumer, ledger, { ...job, attemptsMade: 0 }), error);
  assert.equal(letters.length, 0);
  await assert.rejects(processWorkforceJob(consumer, ledger, { ...job, attemptsMade: 4 }), error);
  assert.deepEqual(letters, [
    {
      eventId: fixture.eventId,
      type: fixture.type,
      code: 'PROCESSING_FAILED',
      attempts: 5,
      payload: fixture,
      tenantId: fixture.tenantId,
    },
  ]);
});

test('an invalid queue job name cannot touch the ledger', async () => {
  const consumer = new ItemCompletedConsumer({
    async recordCompletion() {
      assert.fail('unexpected write');
    },
  });
  const ledger = {
    async quarantine(letter) {
      assert.equal(letter.eventId, fixture.eventId);
      assert.equal(letter.code, 'UNSUPPORTED_SCHEMA');
      assert.equal(letter.attempts, 1);
    },
  };
  await assert.rejects(
    processWorkforceJob(consumer, ledger, {
      name: 'appointment.completed.v1',
      data: fixture,
      attemptsMade: 0,
      opts: { attempts: 5 },
    }),
    { name: 'UnrecoverableError' },
  );
});
