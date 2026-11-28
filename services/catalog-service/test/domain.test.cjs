const test = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../dist/domain/catalog');
const { catalogFixture } = require('../dist/infrastructure/database/seed');

const T = '10000000-0000-4000-8000-000000000001';
const B = '20000000-0000-4000-8000-000000000001';
const branchInput = {
  name: '  An Nhiên  ',
  address: '12 Lê Lợi',
  lat: null,
  lng: null,
  openingHours: [
    { dayOfWeek: 2, open: '09:00', close: '18:00' },
    { dayOfWeek: 1, open: '08:30', close: '20:00' },
  ],
  holidays: ['2026-12-31', '2026-11-20'],
};
const codeOf = (fn) => {
  try {
    fn();
  } catch (error) {
    return { status: error.status, code: error.code, fields: error.details?.map((d) => d.field) };
  }
  return null;
};

test('Vietnam business date and time conversion do not depend on host timezone', () => {
  assert.equal(domain.vietnamToday(new Date('2026-11-15T16:59:59Z')), '2026-11-15');
  assert.equal(domain.vietnamToday(new Date('2026-11-15T17:00:00Z')), '2026-11-16');
  assert.equal(domain.vietnamTimeToUtc('2026-11-16', '09:00'), '2026-11-16T02:00:00Z');
  assert.equal(domain.vietnamTimeToUtc('2026-11-16', '06:30'), '2026-11-15T23:30:00Z');
  assert.equal(domain.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(domain.dayOfWeek('2026-11-16'), 1);
  assert.equal(domain.isLocalDate('2026-02-29'), false);
  assert.equal(domain.isLocalDate('2028-02-29'), true);
  assert.equal(domain.isLocalDate('2026-1-01'), false);
});

test('branch normalization trims, sorts and validates opening hours/holidays (BR04)', () => {
  const branch = domain.normalizeBranch(branchInput);
  assert.equal(branch.name, 'An Nhiên');
  assert.deepEqual(
    branch.openingHours.map((w) => w.dayOfWeek),
    [1, 2],
  );
  assert.deepEqual(branch.holidays, ['2026-11-20', '2026-12-31']);
  const cases = [
    [{ openingHours: [{ dayOfWeek: 1, open: '18:00', close: '09:00' }] }, 'openingHours[0]'],
    [{ openingHours: [{ dayOfWeek: 1, open: '09:00', close: '09:00' }] }, 'openingHours[0]'],
    [
      { openingHours: [{ dayOfWeek: 7, open: '09:00', close: '18:00' }] },
      'openingHours[0].dayOfWeek',
    ],
    [
      {
        openingHours: [
          { dayOfWeek: 1, open: '09:00', close: '12:00' },
          { dayOfWeek: 1, open: '13:00', close: '18:00' },
        ],
      },
      'openingHours[1].dayOfWeek',
    ],
    [{ openingHours: [{ dayOfWeek: 1, open: '9:00', close: '18:00' }] }, 'openingHours[0]'],
    [{ holidays: ['2026-02-30'] }, 'holidays[0]'],
    [{ holidays: ['2026-11-20', '2026-11-20'] }, 'holidays[1]'],
    [{ name: '   ' }, 'name'],
    [{ address: 'x'.repeat(256) }, 'address'],
    [{ lat: 91 }, 'lat'],
    [{ lng: -181 }, 'lng'],
  ];
  for (const [patch, field] of cases) {
    const error = codeOf(() => domain.normalizeBranch({ ...branchInput, ...patch }));
    assert.equal(error?.status, 400, JSON.stringify(patch));
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.ok(error.fields.includes(field), `${field} in ${error.fields}`);
  }
});

test('service validation enforces BR05 boundaries', () => {
  const base = {
    categoryId: null,
    name: 'Massage',
    description: '  ',
    durationMinutes: 600,
    basePrice: 999999999,
    commissionRate: 0.1234,
    imageUrl: 'https://cdn.example.com/a.jpg',
  };
  const ok = domain.normalizeService(base);
  assert.equal(ok.description, null);
  assert.equal(domain.normalizeService({ ...base, durationMinutes: 1, basePrice: 0 }).basePrice, 0);
  for (const [patch, field] of [
    [{ durationMinutes: 0 }, 'durationMinutes'],
    [{ durationMinutes: 601 }, 'durationMinutes'],
    [{ durationMinutes: 30.5 }, 'durationMinutes'],
    [{ basePrice: -1 }, 'basePrice'],
    [{ basePrice: 1000000000 }, 'basePrice'],
    [{ basePrice: 1000.5 }, 'basePrice'],
    [{ commissionRate: 1.0001 }, 'commissionRate'],
    [{ commissionRate: 0.12345 }, 'commissionRate'],
    [{ name: 'x'.repeat(121) }, 'name'],
    [{ imageUrl: 'javascript:alert(1)' }, 'imageUrl'],
  ]) {
    const error = codeOf(() => domain.normalizeService({ ...base, ...patch }));
    assert.deepEqual([error?.status, error?.fields?.includes(field)], [400, true], field);
  }
});

test('requirements are unique per resource type with quantity 1..20 (FR-RES-02)', () => {
  const type1 = '61000000-0000-4000-8000-000000000002';
  const type2 = '61000000-0000-4000-8000-000000000001';
  assert.deepEqual(
    domain.normalizeRequirements([
      { resourceTypeId: type1, quantity: 20 },
      { resourceTypeId: type2, quantity: 1 },
    ]),
    [
      { resourceTypeId: type2, quantity: 1 },
      { resourceTypeId: type1, quantity: 20 },
    ],
  );
  assert.equal(
    codeOf(() =>
      domain.normalizeRequirements([
        { resourceTypeId: type1, quantity: 1 },
        { resourceTypeId: type1, quantity: 2 },
      ]),
    ).status,
    400,
  );
  for (const quantity of [0, 21, 1.5])
    assert.equal(
      codeOf(() => domain.normalizeRequirements([{ resourceTypeId: type1, quantity }])).status,
      400,
    );
});

test('malformed requirement payloads are 400 VALIDATION_ERROR, never TypeError', () => {
  for (const items of [
    null,
    {},
    [null],
    [42],
    [{ quantity: 1 }, { quantity: 1, resourceTypeId: 'x' }],
    [{ resourceTypeId: 123, quantity: 1 }],
    [{ resourceTypeId: 'not-a-uuid', quantity: 1 }],
  ]) {
    const error = codeOf(() => domain.normalizeRequirements(items));
    assert.deepEqual(
      [error?.status, error?.code],
      [400, 'VALIDATION_ERROR'],
      JSON.stringify(items),
    );
  }
});

test('malformed opening hours entries are field errors, never TypeError', () => {
  for (const entry of [null, 1, 'x', []]) {
    const error = codeOf(() => domain.normalizeBranch({ ...branchInput, openingHours: [entry] }));
    assert.deepEqual([error?.status, error?.fields?.includes('openingHours[0]')], [400, true]);
  }
});

const planningInput = (date) => ({
  branch: { id: B, tenantId: T, isActive: true, ...domain.normalizeBranch(branchInput) },
  date,
  revision: 1,
  services: [
    {
      id: '40000000-0000-4000-8000-000000000002',
      name: 'Da',
      durationMinutes: 45,
      unitPrice: 300000,
      commissionRate: null,
      isActive: true,
      requirements: [],
    },
    {
      id: '40000000-0000-4000-8000-000000000001',
      name: 'Massage',
      durationMinutes: 60,
      unitPrice: 500000,
      commissionRate: 0.1,
      isActive: true,
      requirements: [{ resourceTypeId: '61000000-0000-4000-8000-000000000001', quantity: 1 }],
    },
    {
      id: '40000000-0000-4000-8000-000000000009',
      name: 'Ẩn',
      durationMinutes: 60,
      unitPrice: 1,
      commissionRate: null,
      isActive: false,
      requirements: [],
    },
  ],
  resources: [
    {
      id: '60000000-0000-4000-8000-000000000002',
      tenantId: T,
      branchId: B,
      typeId: '61000000-0000-4000-8000-000000000001',
      name: 'Máy',
      status: 'MAINTENANCE',
      isActive: true,
    },
    {
      id: '60000000-0000-4000-8000-000000000003',
      tenantId: T,
      branchId: '20000000-0000-4000-8000-000000000002',
      typeId: '61000000-0000-4000-8000-000000000001',
      name: 'Branch khác',
      status: 'AVAILABLE',
      isActive: true,
    },
    {
      id: '60000000-0000-4000-8000-000000000004',
      tenantId: T,
      branchId: B,
      typeId: '61000000-0000-4000-8000-000000000001',
      name: 'Đã ẩn',
      status: 'AVAILABLE',
      isActive: false,
    },
  ],
});

test('planning snapshot has open window, price/rate/requirements and only active own resources', () => {
  const snapshot = domain.buildCatalogPlanning(planningInput('2026-11-16'));
  assert.equal(snapshot.openAt, '2026-11-16T01:30:00Z');
  assert.equal(snapshot.closeAt, '2026-11-16T13:00:00Z');
  assert.deepEqual(
    snapshot.services.map((s) => [s.id.slice(-1), s.unitPrice, s.commissionRate]),
    [
      ['1', 500000, 0.1],
      ['2', 300000, null],
    ],
  );
  assert.deepEqual(
    snapshot.resources.map((r) => [r.id.slice(-1), r.status]),
    [['2', 'MAINTENANCE']],
  );
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'branchId',
    'closeAt',
    'date',
    'openAt',
    'resources',
    'revision',
    'services',
    'tenantId',
  ]);
});

test('holiday and days without opening window publish null open/close (no slots)', () => {
  assert.deepEqual(
    [domain.buildCatalogPlanning(planningInput('2026-11-20'))].map((s) => [s.openAt, s.closeAt]),
    [[null, null]],
  );
  // 2026-11-18 is Wednesday (3): not configured.
  assert.equal(domain.buildCatalogPlanning(planningInput('2026-11-18')).openAt, null);
});

test('inactive branch or invalid date cannot be published', () => {
  const input = planningInput('2026-11-16');
  assert.equal(
    codeOf(() =>
      domain.buildCatalogPlanning({ ...input, branch: { ...input.branch, isActive: false } }),
    ).status,
    404,
  );
  assert.equal(
    codeOf(() => domain.buildCatalogPlanning({ ...input, date: '2026-13-01' })).status,
    400,
  );
});

test('demo fixture matches docs/04 fixed IDs, prices and relative dates', () => {
  const fixture = catalogFixture(new Date('2026-11-16T03:00:00Z'));
  assert.deepEqual(fixture.publishDates, ['2026-11-17', '2026-11-18']);
  assert.deepEqual(
    fixture.branches.map((b) => [b.id, b.tenantId, b.holidays]),
    [
      ['20000000-0000-4000-8000-000000000001', T, ['2026-11-19']],
      ['20000000-0000-4000-8000-000000000002', T, ['2026-11-19']],
      [
        '20000000-0000-4000-8000-000000000003',
        '10000000-0000-4000-8000-000000000002',
        ['2026-11-19'],
      ],
    ],
  );
  const massage = fixture.services.find((s) => s.id === '40000000-0000-4000-8000-000000000001');
  const skin = fixture.services.find((s) => s.id === '40000000-0000-4000-8000-000000000002');
  assert.deepEqual([massage.durationMinutes, massage.price], [60, 500000]);
  assert.deepEqual([skin.durationMinutes, skin.price], [45, 300000]);
  const room = '60000000-0000-4000-8000-000000000001';
  const roomType = fixture.resources.find((r) => r.id === room).typeId;
  const needsRoom = fixture.requirements.filter((r) => r.resourceTypeId === roomType);
  assert.deepEqual(needsRoom.map((r) => r.serviceId).sort(), [massage.id, skin.id]);
  assert.ok(fixture.resources.some((r) => r.id === '60000000-0000-4000-8000-000000000002'));
});
