// Last in the disposable booking DB runner: exercises the real runtime role and queue transport.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const net = require('node:net');
const { DataSource } = require('typeorm');
const { Queue } = require('bullmq');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { PostgresOutboxStore } = require('../dist/infrastructure/outbox/postgres-store');
const { OutboxDispatcher } = require('../dist/infrastructure/outbox/dispatcher');
const { BullmqEventPublisher } = require('../dist/infrastructure/outbox/bullmq-publisher');

if (!/^booking_[a-z0-9_]+_test$/.test(process.env.DB_NAME ?? ''))
  throw new Error('Outbox integration chỉ chạy trên booking_*_test');

let source;
let store;
const tenantA = randomUUID();
const tenantB = randomUUID();
const connection = { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT) };

async function dispatcherContext(work) {
  return source.transaction(async (manager) => {
    await manager.query(`SELECT set_config('app.role', 'OUTBOX_DISPATCHER', true)`);
    return work(manager);
  });
}

async function seed(destinations = ['notification'], tenant = tenantA) {
  const eventId = randomUUID();
  const aggregateId = randomUUID();
  const requestId = randomUUID();
  await source.transaction(async (manager) => {
    await manager.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
    await manager.query(
      `INSERT INTO outbox_event(tenant_id,event_id,event_type,aggregate_id,aggregate_version,
        occurred_at,request_id,payload,destinations) VALUES($1,$2,$3,$4,1,now(),$5,$6,$7)`,
      [
        tenant,
        eventId,
        'appointment.completed.v1',
        aggregateId,
        requestId,
        {
          appointment: {
            id: aggregateId,
            code: 'APT-OUTBOX-TEST',
            tenantId: tenant,
            branchId: randomUUID(),
            customerId: randomUUID(),
            customerName: 'Khách kiểm thử',
            customerEmail: null,
            startAt: '2026-11-19T01:00:00Z',
            endAt: '2026-11-19T02:00:00Z',
            status: 'COMPLETED',
            items: [
              {
                id: randomUUID(),
                serviceId: randomUUID(),
                serviceName: 'Massage',
                staffId: randomUUID(),
                staffName: 'Kỹ thuật viên',
                resourceIds: [],
                unitPrice: 500000,
                startAt: '2026-11-19T01:00:00Z',
                endAt: '2026-11-19T02:00:00Z',
                status: 'DONE',
                serviceCommissionRate: 0.05,
                staffCommissionRate: 0.1,
              },
            ],
            depositMode: 'NONE',
            depositAmount: 0,
            taxRate: 0.08,
            note: null,
            version: 1,
          },
          completedAt: '2026-11-19T02:00:00Z',
          actorId: randomUUID(),
        },
        JSON.stringify(destinations),
      ],
    );
  });
  return eventId;
}

test.before(async () => {
  source = new DataSource(databaseOptions('runtime'));
  await source.initialize();
  store = new PostgresOutboxStore(source);
  // Deliver earlier flow fixtures through a fake queue, preserving their business/audit data.
  for (;;) {
    const earlier = await store.claim(100);
    if (!earlier.length) break;
    for (const row of earlier)
      for (const destination of row.event.destinations) await store.acknowledge(row, destination);
  }
});
test.after(async () => {
  if (source?.isInitialized) await source.destroy();
});

test('runtime RLS limits ordinary reads; concurrent dispatcher claims are disjoint across tenants', async () => {
  const ids = await Promise.all([
    seed(),
    seed(),
    seed(['payment'], tenantB),
    seed(['payment'], tenantB),
  ]);
  assert.deepEqual(
    await source.query('SELECT event_id FROM outbox_event WHERE event_id = ANY($1::uuid[])', [ids]),
    [],
  );
  const other = new PostgresOutboxStore(source);
  const [first, second] = await Promise.all([store.claim(2), other.claim(2)]);
  const all = [...first, ...second];
  assert.equal(first.length, 2);
  assert.equal(second.length, 2);
  assert.deepEqual(all.map((row) => row.event.eventId).sort(), ids.sort());
  assert.equal(new Set(all.map((row) => row.id)).size, 4);
  assert.equal(all.filter((row) => row.event.tenantId === tenantA).length, 2);
  assert.deepEqual(await store.claim(100), []);
  for (const row of all) {
    assert.equal(row.attempt, 1);
    const [state] = await dispatcherContext((manager) =>
      manager.query('SELECT next_attempt_at - now() AS remaining FROM outbox_event WHERE id=$1', [
        row.id,
      ]),
    );
    assert.ok(state.remaining.seconds >= 28 && state.remaining.seconds <= 30);
    for (const destination of row.event.destinations)
      assert.equal(await store.acknowledge(row, destination), true);
  }
  assert.deepEqual(await store.claim(100), []);
});

test('SKIP LOCKED leaves a locked row for another poll; expired lease fences stale ACK/retry', async () => {
  const lockedId = await seed();
  const availableId = await seed();
  const runner = source.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  let available;
  try {
    await runner.query(`SELECT set_config('app.role', 'OUTBOX_DISPATCHER', true)`);
    await runner.query('SELECT id FROM outbox_event WHERE event_id=$1 FOR UPDATE', [lockedId]);
    const rows = await store.claim(100);
    assert.deepEqual(
      rows.map((row) => row.event.eventId),
      [availableId],
    );
    [available] = rows;
  } finally {
    await runner.rollbackTransaction();
    await runner.release();
  }
  const [locked] = await store.claim(100);
  assert.equal(locked.event.eventId, lockedId);
  assert.equal(await store.acknowledge(locked, 'notification'), true);

  await store.retry(available, 1);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const [newLease] = await store.claim(1);
  assert.equal(newLease.event.eventId, availableId);
  assert.equal(newLease.attempt, available.attempt + 1);
  assert.equal(await store.acknowledge(available, 'notification'), false);
  await store.retry(available, 1);
  assert.deepEqual(await store.claim(100), []);
  assert.equal(await store.acknowledge(newLease, 'notification'), true);
});

test('partial fan-out ACK survives queue outage; recovery retries only the pending destination', async () => {
  const eventId = await seed(['payment', 'notification']);
  const jobs = [];
  const dispatcher = new OutboxDispatcher(
    store,
    {
      async publish(destination, envelope) {
        jobs.push({ destination, eventId: envelope.eventId });
        if (destination === 'payment') throw new Error('Redis unavailable');
      },
      async close() {},
    },
    () => {},
    () => 0,
  );
  await dispatcher.dispatch();
  const [record] = await dispatcherContext((manager) =>
    manager.query('SELECT delivered_destinations,attempts FROM outbox_event WHERE event_id=$1', [
      eventId,
    ]),
  );
  assert.deepEqual(record.delivered_destinations, ['notification']);
  assert.equal(record.attempts, 1);
  await dispatcherContext((manager) =>
    manager.query('UPDATE outbox_event SET next_attempt_at=now() WHERE event_id=$1', [eventId]),
  );
  await new OutboxDispatcher(store, {
    async publish(destination, envelope) {
      jobs.push({ destination, eventId: envelope.eventId });
    },
    async close() {},
  }).dispatch();
  assert.deepEqual(
    jobs.map((job) => job.destination),
    ['payment', 'notification', 'payment'],
  );
  assert.ok(jobs.every((job) => job.eventId === eventId));
  assert.deepEqual(await store.claim(100), []);
});

test('real BullMQ enqueues independent jobs once per destination with the complete envelope', async () => {
  assert.ok(
    connection.host && Number.isInteger(connection.port),
    'Runner phải cấp Redis dùng một lần',
  );
  const eventId = await seed(['payment', 'notification']);
  const publisher = new BullmqEventPublisher(connection);
  const queues = ['payment', 'notification'].map(
    (destination) =>
      new Queue(`spa.${destination}.events.v1`, {
        connection: { ...connection, maxRetriesPerRequest: 1 },
      }),
  );
  try {
    await new OutboxDispatcher(store, publisher).dispatch();
    for (const [index, destination] of ['payment', 'notification'].entries()) {
      const job = await queues[index].getJob(`${destination}-${eventId}`);
      assert.ok(job);
      assert.equal(job.name, 'appointment.completed.v1');
      assert.equal(job.data.eventId, eventId);
      assert.equal(job.data.schemaVersion, 1);
      assert.equal(job.data.tenantId, job.data.payload.appointment.tenantId);
      assert.equal(job.data.aggregateId, job.data.payload.appointment.id);
      assert.equal(job.data.payload.appointment.items[0].staffCommissionRate, 0.1);
      assert.equal(job.opts.attempts, 5);
      assert.equal(job.opts.removeOnComplete.age, 604800);
      // Queue-level duplicate protection is stable across dispatcher retries.
      await publisher.publish(destination, job.data);
      assert.equal(await queues[index].getWaitingCount(), 1);
    }
    assert.deepEqual(await store.claim(100), []);
  } finally {
    await publisher.close();
    await Promise.all(queues.map((queue) => queue.close()));
  }
});

test(
  'real producer connection outage keeps outbox pending and recovers with the same event ID',
  { timeout: 15000 },
  async () => {
    const sockets = new Set();
    const proxy = net.createServer((socket) => {
      const remote = net.connect(connection.port, connection.host);
      for (const stream of [socket, remote]) {
        sockets.add(stream);
        stream.once('close', () => sockets.delete(stream));
        stream.once('error', () => {
          socket.destroy();
          remote.destroy();
        });
      }
      socket.pipe(remote).pipe(socket);
    });
    const listen = (port) =>
      new Promise((resolve, reject) => {
        proxy.once('error', reject);
        proxy.listen(port, '127.0.0.1', () => {
          proxy.removeListener('error', reject);
          resolve();
        });
      });
    const closeProxy = () => new Promise((resolve) => proxy.close(resolve));
    await listen(0);
    const port = proxy.address().port;
    await closeProxy();
    const eventId = await seed(['notification']);
    const publisher = new BullmqEventPublisher({ host: '127.0.0.1', port });
    const dispatcher = new OutboxDispatcher(store, publisher, () => {});
    const queue = new Queue('spa.notification.events.v1', {
      connection: { ...connection, maxRetriesPerRequest: 1 },
    });
    try {
      await dispatcher.dispatch();
      const [pending] = await dispatcherContext((manager) =>
        manager.query(
          'SELECT delivered_destinations,attempts FROM outbox_event WHERE event_id=$1',
          [eventId],
        ),
      );
      assert.deepEqual(pending.delivered_destinations, []);
      assert.equal(pending.attempts, 1);
      assert.equal(await queue.getJob(`notification-${eventId}`), undefined);
      await listen(port);
      await dispatcherContext((manager) =>
        manager.query('UPDATE outbox_event SET next_attempt_at=now() WHERE event_id=$1', [eventId]),
      );
      await dispatcher.dispatch();
      const job = await queue.getJob(`notification-${eventId}`);
      assert.ok(job);
      assert.equal(job.data.eventId, eventId);
      const [delivered] = await dispatcherContext((manager) =>
        manager.query(
          'SELECT delivered_destinations,attempts FROM outbox_event WHERE event_id=$1',
          [eventId],
        ),
      );
      assert.deepEqual(delivered.delivered_destinations, ['notification']);
      assert.equal(delivered.attempts, 2);
    } finally {
      await publisher.close();
      await queue.close();
      for (const socket of sockets) socket.destroy();
      if (proxy.listening) await closeProxy();
    }
  },
);
