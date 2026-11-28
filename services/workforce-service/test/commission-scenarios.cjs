const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtemp, rm, rmdir, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { Queue, QueueEvents } = require('bullmq');
const { workforceEventsQueue } = require('../dist/infrastructure/event-worker');
const fixture = require('./fixtures/item-completed.json');

exports.runCommissionScenarios = async (t, context) => {
  const {
    admin,
    request,
    error,
    tenantId,
    foreignTenant,
    destination,
    staffId,
    staff,
    otherStaff,
    owner,
    manager,
    receivingManager,
    receptionist,
    foreignOwner,
  } = context;
  const period = '2026-12';
  const branchCommissions = `/branches/${destination}/commissions`;
  const list = branchCommissions + `?payPeriod=${period}`;
  let firstEvent;
  let originalCommission;

  function completed({ rate = 0.1, tenant = tenantId } = {}) {
    const envelope = structuredClone(fixture);
    envelope.eventId = randomUUID();
    envelope.aggregateId = randomUUID();
    envelope.tenantId = tenant;
    envelope.payload.actorId = staff.id;
    envelope.payload.branchId = destination;
    envelope.payload.item.id = envelope.aggregateId;
    envelope.payload.item.staffId = staffId;
    envelope.payload.item.staffCommissionRate = rate;
    return envelope;
  }

  await t.test(
    'BullMQ deduplicates DONE across job IDs, handles zero rate, and quarantines invalid events',
    async () => {
      const connection = { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT) };
      const queue = new Queue(workforceEventsQueue, { connection });
      const events = new QueueEvents(workforceEventsQueue, { connection });
      t.after(async () => {
        await events.close();
        await queue.close();
      });
      await events.waitUntilReady();

      async function deliver(envelope, jobId = `workforce-${envelope.eventId}`) {
        const job = await queue.add(fixture.type, envelope, {
          jobId,
          attempts: 5,
          backoff: { type: 'exponential', delay: 20 },
        });
        return job.waitUntilFinished(events, 5000);
      }

      firstEvent = completed();
      assert.equal(await deliver(firstEvent), 'APPLIED');
      const replays = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          deliver(firstEvent, `workforce-${firstEvent.eventId}-replay-${i}`),
        ),
      );
      assert.deepEqual(replays, Array(5).fill('DUPLICATE'));
      assert.equal(
        await deliver({ ...firstEvent, eventId: randomUUID(), aggregateVersion: 1 }),
        'DUPLICATE',
      );
      const rows = await request('GET', list, receivingManager);
      assert.equal(rows.status, 200);
      assert.equal(rows.body.total, 1);
      originalCommission = rows.body.items[0];
      // The master rate changed in the scheduling scenarios. The ledger uses the event snapshot.
      assert.deepEqual(originalCommission, {
        id: originalCommission.id,
        appointmentItemId: firstEvent.aggregateId,
        staffId,
        branchId: destination,
        baseAmount: 500000,
        appliedRate: 0.1,
        rateSource: 'STAFF',
        amount: 50000,
        payPeriod: period,
        isAdjustment: false,
        originalId: null,
        reversesRecordId: null,
        note: null,
      });
      const zero = completed({ rate: 0 });
      assert.equal(await deliver(zero), 'APPLIED');
      const differentId = structuredClone(zero);
      differentId.eventId = randomUUID();
      differentId.payload.item.staffCommissionRate = 0.1;
      assert.equal(await deliver(differentId), 'DUPLICATE');
      assert.equal((await request('GET', list, owner)).body.total, 1);

      const foreign = completed({ rate: 0, tenant: foreignTenant });
      await assert.rejects(deliver(foreign), /STAFF_TENANT_MISMATCH/);
      const [{ claimed }] = await admin.query(
        'SELECT count(*)::int AS claimed FROM inbox_event WHERE event_id=$1',
        [foreign.eventId],
      );
      assert.equal(claimed, 0);
      assert.equal(
        await deliver({ ...foreign, tenantId }, `workforce-${foreign.eventId}-recovered`),
        'APPLIED',
      );

      const invalid = { ...completed(), schemaVersion: 2, extra: 'do-not-retain-test-marker' };
      await assert.rejects(deliver(invalid), /UNSUPPORTED_SCHEMA/);
      const [letter] = await admin.query(
        'SELECT attempts, payload, error_code, tenant_id FROM dead_letter WHERE event_id = $1',
        [invalid.eventId],
      );
      assert.equal(letter.attempts, 1);
      assert.equal(letter.error_code, 'UNSUPPORTED_SCHEMA');
      assert.equal(letter.tenant_id, null);
      assert.ok(!JSON.stringify(letter.payload).includes(invalid.extra));
    },
  );

  await t.test(
    'commission scope, concurrent deductions, and one reversal preserve original amounts',
    async () => {
      const adjust = `${branchCommissions}/${originalCommission.id}/adjustments`;
      const reversal = (id) => `${branchCommissions}/${id}/reversal`;
      const deduction = { reduceBy: 10000, reason: 'Đối chiếu dịch vụ tại quầy' };
      const myList = `/me/commissions?payPeriod=${period}`;
      assert.deepEqual((await request('GET', myList, staff)).body.items, [originalCommission]);
      assert.equal((await request('GET', myList, otherStaff)).body.total, 0);
      error(await request('GET', list, manager), 404, 'NOT_FOUND');
      error(await request('GET', list, foreignOwner), 404, 'NOT_FOUND');
      error(await request('GET', list, receptionist), 403, 'FORBIDDEN');
      error(await request('POST', adjust, manager, deduction), 404, 'NOT_FOUND');
      error(
        await request('POST', adjust, owner, { ...deduction, reason: '  ' }),
        400,
        'VALIDATION_ERROR',
      );
      error(
        await request('POST', reversal(originalCommission.id), owner, { reason: 'Hồ sơ gốc' }),
        404,
        'NOT_FOUND',
      );

      const replay = { key: 'commission-adjustment-01' };
      const changed = await request('POST', adjust, receivingManager, deduction, replay);
      assert.equal(changed.status, 201, JSON.stringify(changed.body));
      assert.equal(changed.body.amount, -10000);
      assert.equal(changed.body.originalId, originalCommission.id);
      assert.equal(changed.body.payPeriod, period);
      assert.deepEqual(await request('POST', adjust, receivingManager, deduction, replay), changed);
      error(
        await request('POST', adjust, receivingManager, { ...deduction, reduceBy: 40001 }),
        409,
        'COMMISSION_ADJUSTMENT_EXCEEDS',
      );

      const reversals = await Promise.all(
        ['Hoàn điều chỉnh A', 'Hoàn điều chỉnh B'].map((reason) =>
          request('POST', reversal(changed.body.id), receivingManager, { reason }),
        ),
      );
      assert.deepEqual(reversals.map(({ status }) => status).sort(), [201, 409]);
      const undone = reversals.find(({ status }) => status === 201);
      assert.equal(undone.body.amount, 10000);
      assert.equal(undone.body.reversesRecordId, changed.body.id);
      error(
        reversals.find(({ status }) => status === 409),
        409,
        'COMMISSION_ADJUSTMENT_ALREADY_REVERSED',
      );
      const contenders = await Promise.all(
        ['A', 'B'].map((reason) =>
          request('POST', adjust, receivingManager, { reduceBy: 30000, reason }),
        ),
      );
      assert.deepEqual(contenders.map(({ status }) => status).sort(), [201, 409]);
      error(
        contenders.find(({ status }) => status === 409),
        409,
        'COMMISSION_ADJUSTMENT_EXCEEDS',
      );
      const current = (await request('GET', myList, staff)).body.items;
      assert.deepEqual(
        current.find(({ id }) => id === originalCommission.id),
        originalCommission,
      );
      assert.equal(
        current.reduce((sum, entry) => sum + entry.amount, 0),
        20000,
      );
      const audit = await admin.query(
        "SELECT actor_id, action, reason, created_at FROM audit_log WHERE tenant_id=$1 AND entity_type='commission_record'",
        [tenantId],
      );
      assert.equal(audit.filter(({ action }) => action === 'commission.created').length, 1);
      assert.equal(audit.filter(({ action }) => action === 'commission.adjusted').length, 2);
      const reversalAudit = audit.find(({ action }) => action === 'commission.reversed');
      assert.equal(reversalAudit.actor_id, receivingManager.id);
      assert.equal(reversalAudit.reason, undone.body.note);
      assert.ok(reversalAudit.created_at instanceof Date);
    },
  );

  await t.test(
    'operator replay retains event identity and records the operator in audit',
    async () => {
      const sandbox = await mkdtemp(join(tmpdir(), 'spa-workforce-replay-'));
      const path = join(sandbox, 'original.json');
      try {
        await writeFile(path, JSON.stringify(firstEvent));
        const { stdout } = await promisify(execFile)(process.execPath, [
          join(__dirname, '../dist/infrastructure/replay-completion.js'),
          '--file',
          path,
          '--actor-id',
          owner.id,
          '--reason',
          'Kiểm replay khi phục hồi',
        ]);
        assert.deepEqual(JSON.parse(stdout), { eventId: firstEvent.eventId, outcome: 'DUPLICATE' });
        const [audit] = await admin.query(
          "SELECT actor_id, reason FROM audit_log WHERE entity_id=$1 AND action='commission.event_replayed'",
          [firstEvent.eventId],
        );
        assert.deepEqual(audit, { actor_id: owner.id, reason: 'Kiểm replay khi phục hồi' });
        await assert.rejects(admin.undoLastMigration(), /Inbox Workforce đã ghi item/);
      } finally {
        await rm(path, { force: true });
        await rmdir(sandbox);
      }
    },
  );
};
