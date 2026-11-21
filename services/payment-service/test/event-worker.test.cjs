// Retry/give-up decision of the BullMQ processor (events.md §2: 5 attempts, then dead letter).
const test = require('node:test');
const assert = require('node:assert/strict');
const { UnrecoverableError } = require('bullmq');
const { processEventJob } = require('../dist/infrastructure/event-worker');

function fakeConsumer(behaviour) {
  const calls = { handle: [], giveUp: [] };
  return {
    calls,
    async handle(data, attempt) {
      calls.handle.push(attempt);
      return behaviour();
    },
    async giveUp(data, attempts, code) {
      calls.giveUp.push([attempts, code]);
    },
  };
}
const boom = () => {
  throw new Error('db down');
};
const job = (attemptsMade, attempts) => ({
  data: { eventId: 'e' },
  attemptsMade,
  opts: attempts === undefined ? {} : { attempts },
});

test('success returns the consumer outcome with a 1-based attempt number', async () => {
  const consumer = fakeConsumer(() => 'APPLIED');
  assert.equal(await processEventJob(consumer, job(2, 5)), 'APPLIED');
  assert.deepEqual(consumer.calls.handle, [3]);
  assert.deepEqual(consumer.calls.giveUp, []);
});

test('failures before the last attempt rethrow without a dead letter', async () => {
  for (const attemptsMade of [0, 1, 2, 3]) {
    const consumer = fakeConsumer(boom);
    await assert.rejects(processEventJob(consumer, job(attemptsMade, 5)), /db down/);
    assert.deepEqual(consumer.calls.giveUp, [], `attemptsMade=${attemptsMade}`);
  }
});

test('the last attempt records PROCESSING_FAILED and still fails the job', async () => {
  const consumer = fakeConsumer(boom);
  await assert.rejects(processEventJob(consumer, job(4, 5)), /db down/);
  assert.deepEqual(consumer.calls.giveUp, [[5, 'PROCESSING_FAILED']]);
});

test('a job without an attempts option gives up on its first failure', async () => {
  const consumer = fakeConsumer(boom);
  await assert.rejects(processEventJob(consumer, job(0, undefined)), /db down/);
  assert.deepEqual(consumer.calls.giveUp, [[1, 'PROCESSING_FAILED']]);
});

test('an event without a valid eventId fails as unrecoverable (no retry, no dead letter)', async () => {
  const consumer = fakeConsumer(() => 'UNIDENTIFIABLE');
  await assert.rejects(
    processEventJob(consumer, job(0, 5)),
    (e) => e instanceof UnrecoverableError,
  );
  assert.deepEqual(consumer.calls.giveUp, []);
});
