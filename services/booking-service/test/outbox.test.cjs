const test = require('node:test');
const assert = require('node:assert/strict');
const { OutboxDispatcher } = require('../dist/infrastructure/outbox/dispatcher');
const {
  BullmqEventPublisher,
  EVENT_JOB_OPTIONS,
} = require('../dist/infrastructure/outbox/bullmq-publisher');

function lease(destinations = ['payment', 'notification']) {
  return {
    id: '74000000-0000-4000-8000-000000000401',
    attempt: 1,
    delivered: [],
    event: {
      eventId: '74000000-0000-4000-8000-000000000402',
      type: 'appointment.completed.v1',
      aggregateId: '74000000-0000-4000-8000-000000000403',
      aggregateVersion: 4,
      occurredAt: new Date('2026-11-19T01:00:00Z'),
      tenantId: '74000000-0000-4000-8000-000000000404',
      requestId: '74000000-0000-4000-8000-000000000405',
      payload: { appointment: { id: '74000000-0000-4000-8000-000000000403' } },
      destinations,
    },
  };
}

function storage(row) {
  let due = true;
  return {
    retries: [],
    async claim() {
      if (!due || row.delivered.length === row.event.destinations.length) return [];
      due = false;
      return [{ ...row, delivered: [...row.delivered] }];
    },
    async acknowledge(current, destination) {
      assert.equal(current.attempt, row.attempt);
      if (!row.delivered.includes(destination)) row.delivered.push(destination);
      return true;
    },
    async retry(current, delay) {
      this.retries.push(delay);
    },
    recover() {
      due = true;
      row.attempt++;
    },
  };
}

test('outbox fan-out persists each ACK; recovery sends only the destination still pending', async () => {
  const row = lease();
  const store = storage(row);
  const jobs = [];
  let paymentAvailable = false;
  const dispatcher = new OutboxDispatcher(
    store,
    {
      async publish(destination, envelope) {
        jobs.push({ destination, envelope });
        if (destination === 'payment' && !paymentAvailable) throw new Error('Redis down');
      },
      async close() {},
    },
    () => {},
    () => 1,
  );
  await dispatcher.dispatch();
  assert.deepEqual(row.delivered, ['notification']);
  assert.deepEqual(store.retries, [1000]);
  paymentAvailable = true;
  store.recover();
  await dispatcher.dispatch();
  assert.deepEqual(
    jobs.map((job) => job.destination),
    ['payment', 'notification', 'payment'],
  );
  assert.deepEqual(row.delivered, ['notification', 'payment']);
  assert.deepEqual(jobs[0].envelope, jobs[2].envelope);
  assert.deepEqual(Object.keys(jobs[0].envelope).sort(), [
    'aggregateId',
    'aggregateVersion',
    'eventId',
    'occurredAt',
    'payload',
    'requestId',
    'schemaVersion',
    'tenantId',
    'type',
  ]);
  assert.equal(jobs[0].envelope.schemaVersion, 1);
  assert.equal(jobs[0].envelope.occurredAt, '2026-11-19T01:00:00Z');
});

test('crash after enqueue before ACK replays the same event; a stale lease stops acknowledging', async () => {
  const row = lease(['workforce']);
  const store = storage(row);
  const acknowledge = store.acknowledge;
  let crashed = true;
  store.acknowledge = async (...args) => {
    if (crashed) throw new Error('DB disconnected after queue accepted');
    return acknowledge(...args);
  };
  const published = [];
  const publisher = {
    async publish(...args) {
      published.push(args);
    },
    async close() {},
  };
  const dispatcher = new OutboxDispatcher(
    store,
    publisher,
    () => {},
    () => 0,
  );
  await dispatcher.dispatch();
  assert.deepEqual(row.delivered, []);
  assert.deepEqual(store.retries, [500]);
  crashed = false;
  store.recover();
  await dispatcher.dispatch();
  assert.deepEqual(published[0], published[1]);

  const stale = storage(lease());
  stale.acknowledge = async () => false;
  const sent = [];
  await new OutboxDispatcher(stale, {
    async publish(destination) {
      sent.push(destination);
    },
    async close() {},
  }).dispatch();
  assert.deepEqual(sent, ['payment']);
  assert.deepEqual(stale.retries, []);
});

test('BullMQ publisher uses separate queues, stable job IDs and the event retry/retention contract', async () => {
  const queues = [];
  const jobs = [];
  const closed = [];
  const publisher = new BullmqEventPublisher({ host: 'redis', port: 6379 }, (name) => {
    queues.push(name);
    return {
      async add(...args) {
        jobs.push({ queue: name, args });
      },
      async close() {
        closed.push(name);
      },
    };
  });
  const envelope = { ...lease().event, schemaVersion: 1, occurredAt: '2026-11-19T01:00:00Z' };
  await publisher.publish('payment', envelope);
  await publisher.publish('notification', envelope);
  assert.deepEqual(queues, ['spa.payment.events.v1', 'spa.notification.events.v1']);
  assert.deepEqual(
    jobs.map((job) => job.queue),
    ['spa.payment.events.v1', 'spa.notification.events.v1'],
  );
  for (const {
    queue,
    args: [name, data, options],
  } of jobs) {
    assert.equal(name, envelope.type);
    assert.equal(data, envelope);
    assert.equal(options.jobId, `${queue.split('.')[1]}-${envelope.eventId}`);
    assert.equal(options.jobId.includes(':'), false);
    assert.equal(options.attempts, 5);
    assert.deepEqual(options.backoff, { type: 'exponential', delay: 1000, jitter: 0.5 });
    assert.deepEqual(options.removeOnComplete, { age: 604800 });
    assert.equal(options.removeOnFail, false);
  }
  assert.equal(EVENT_JOB_OPTIONS.attempts, 5);
  await publisher.close();
  assert.deepEqual(closed, queues);
});

test('poll loop catches dependency failures and shutdown waits for the active poll', async () => {
  let resolvePoll;
  const pending = new Promise((resolve) => {
    resolvePoll = resolve;
  });
  let claims = 0;
  let closed = false;
  const dispatcher = new OutboxDispatcher(
    {
      async claim() {
        claims++;
        await pending;
        return [];
      },
    },
    {
      async close() {
        closed = true;
      },
    },
  );
  dispatcher.start();
  dispatcher.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const stopped = dispatcher.stop();
  assert.equal(closed, false);
  resolvePoll();
  await stopped;
  assert.equal(claims, 1);
  assert.equal(closed, true);
});
