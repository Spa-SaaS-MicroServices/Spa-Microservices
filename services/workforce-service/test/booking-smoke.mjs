import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { Queue, QueueEvents } from 'bullmq';

const eventType = 'appointment.item-completed.v1';
const queueName = 'spa.workforce.events.v1';
const serviceId = '40000000-0000-4000-8000-000000000001';
const clock = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });

function required(name) {
  const value = process.env[name]?.trim();
  assert.ok(value, `Cần đặt ${name} cho stack kiểm thử dùng một lần`);
  return value;
}

async function until(description, read) {
  const deadline = Date.now() + 20_000;
  do {
    const result = await read();
    if (result) return result;
    await setTimeout(250);
  } while (Date.now() < deadline);
  assert.fail(description);
}

async function main() {
  const gateway = new URL(required('WORKFORCE_SMOKE_GATEWAY'));
  assert.equal(gateway.protocol, 'http:');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(gateway.hostname));
  assert.ok(!gateway.username && !gateway.password);
  const redisPort = Number(required('WORKFORCE_SMOKE_REDIS_PORT'));
  assert.ok(Number.isInteger(redisPort) && redisPort > 0 && redisPort <= 65535);
  const ownerToken = required('WORKFORCE_SMOKE_OWNER_TOKEN');
  const counterToken = required('WORKFORCE_SMOKE_COUNTER_TOKEN');
  const staffToken = required('WORKFORCE_SMOKE_STAFF_TOKEN');
  const tomorrow = new Date(`${clock.format(new Date())}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const date = tomorrow.toISOString().slice(0, 10);

  async function call(path, { method = 'GET', token, body, status = 200 } = {}) {
    const headers = { 'idempotency-key': randomUUID() };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body) headers['content-type'] = 'application/json';
    const response = await fetch(new URL(`/api${path}`, gateway), {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(7_000),
    });
    const dto = await response.json();
    assert.equal(
      response.status,
      status,
      `${method} ${path}: ${response.status} ${dto.code ?? ''}`,
    );
    return dto;
  }

  const [owner, counter, staff] = await Promise.all(
    [ownerToken, counterToken, staffToken].map((token) => call('/identity/auth/me', { token })),
  );
  assert.equal(owner.role, 'TENANT_OWNER');
  assert.equal(counter.role, 'RECEPTIONIST');
  assert.equal(staff.role, 'STAFF');
  assert.ok(owner.tenantId && counter.branchId);
  assert.equal(counter.tenantId, owner.tenantId);
  assert.equal(staff.tenantId, owner.tenantId);
  assert.equal(staff.branchId, counter.branchId);
  const { tenantId } = owner;
  const { branchId } = counter;
  const workforce = `/workforce/branches/${branchId}`;
  const booking = `/booking/branches/${branchId}`;
  const staffInput = {
    userId: staff.id,
    branchId,
    fullName: 'KTV kiểm thử Workforce',
    phone: '0900009876',
    serviceIds: [serviceId],
    commissionRate: 0.1,
  };
  const profile = await call('/workforce/staff', {
    method: 'POST',
    token: ownerToken,
    status: 201,
    body: staffInput,
  });
  await call('/workforce/work-shifts', {
    method: 'POST',
    token: ownerToken,
    status: 201,
    body: {
      staffId: profile.id,
      branchId,
      date,
      startAt: `${date}T02:00:00Z`,
      endAt: `${date}T11:00:00Z`,
    },
  });

  const items = [{ serviceId, staffId: profile.id }];
  const slotsPath = `/booking/public/tenants/${tenantId}/branches/${branchId}/available-slots?date=${date}`;
  const unpublished = await call(slotsPath, { method: 'POST', body: { items }, status: 409 });
  assert.equal(unpublished.code, 'PLANNING_DAY_NOT_PUBLISHED');
  const published = await call(`${workforce}/planning-days`, {
    method: 'POST',
    token: ownerToken,
    status: 201,
    body: { date },
  });
  assert.equal(published.revision, 1);
  await call(`/workforce/staff/${profile.id}`, {
    method: 'PUT',
    token: ownerToken,
    body: { ...staffInput, commissionRate: 0.2 },
  });
  const slots = await call(slotsPath, { method: 'POST', body: { items } });
  assert.ok(slots.items[0], 'Booking phải trả slot từ ngày Workforce đã công bố');
  await call(
    `/workforce/internal/branches/${branchId}/planning-days/${date}?tenantId=${tenantId}`,
    {
      status: 404,
    },
  );
  console.log('PASS Booking đọc ngày Workforce đã công bố qua service nội bộ');

  const phone = '0900009786';
  const customer = await call(`${booking}/walk-in-customers`, {
    method: 'POST',
    token: counterToken,
    status: 201,
    body: { fullName: 'Khách kiểm thử Workforce', phone },
  });
  const appointment = await call(`${booking}/appointments`, {
    method: 'POST',
    token: counterToken,
    status: 201,
    body: {
      customerId: customer.id,
      customerPhone: phone,
      date,
      startAt: slots.items[0].startAt,
      items,
    },
  });
  const [item] = appointment.items;
  assert.equal(item.staffId, profile.id);
  assert.equal(item.unitPrice, 500_000);
  await call(`${booking}/appointments/${appointment.id}/check-in`, {
    method: 'POST',
    token: counterToken,
  });
  const itemPath = `/booking/me/appointment-items/${item.id}/status`;
  for (const status of ['IN_PROGRESS', 'DONE']) {
    const result = await call(itemPath, { method: 'PATCH', token: staffToken, body: { status } });
    assert.equal(result.items.find((member) => member.id === item.id)?.status, status);
  }

  const connection = { host: '127.0.0.1', port: redisPort, maxRetriesPerRequest: null };
  const queue = new Queue(queueName, { connection });
  const events = new QueueEvents(queueName, { connection });
  const onError = () => console.error('Mất kết nối queue Workforce của stack kiểm thử');
  queue.on('error', onError);
  events.on('error', onError);
  try {
    const event = await until('Không tìm thấy job gốc đã hoàn thành', async () => {
      const jobs = await queue.getJobs(['completed'], 0, 24);
      return jobs.find((job) => job.name === eventType && job.data.aggregateId === item.id);
    });
    assert.equal(event.data.tenantId, tenantId);
    assert.equal(event.data.payload.item.staffCommissionRate, 0.1);
    const payPeriod = clock.format(new Date(event.data.payload.completedAt)).slice(0, 7);
    async function commissions() {
      const ledger = await call(`/workforce/me/commissions?payPeriod=${payPeriod}`, {
        token: staffToken,
      });
      return ledger.items.filter((record) => record.appointmentItemId === item.id);
    }
    const records = await commissions();
    assert.equal(records.length, 1);
    const [original] = records;
    assert.equal(original.baseAmount, 500_000);
    assert.equal(original.appliedRate, 0.1);
    assert.equal(original.rateSource, 'STAFF');
    assert.equal(original.amount, 50_000);
    assert.equal(original.isAdjustment, false);
    assert.equal(original.payPeriod, payPeriod);
    console.log('PASS Booking DONE → Redis → Workforce ghi 50.000 ₫ theo snapshot 10%');

    await events.waitUntilReady();
    const replay = await queue.add(eventType, event.data, {
      jobId: `smoke-replay-${randomUUID()}`,
    });
    await replay.waitUntilFinished(events, 10_000);
    assert.deepEqual(await commissions(), records);
    console.log('PASS Replay cùng envelope qua job mới giữ nguyên một dòng hoa hồng');
  } finally {
    await Promise.all([events.close(), queue.close()]);
  }
}

await main();
