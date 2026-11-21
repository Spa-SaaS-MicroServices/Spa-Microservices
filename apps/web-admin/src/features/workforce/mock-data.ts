import type { components } from '@spa/contracts/workforce';

type Schemas = components['schemas'];

const tenantId = '10000000-0000-4000-8000-000000000001';
const homeBranchId = '20000000-0000-4000-8000-000000000001';
const hostBranchId = '20000000-0000-4000-8000-000000000002';
const staffId = '50000000-0000-4000-8000-000000000001';
const userId = '60000000-0000-4000-8000-000000000001';
const date = '2026-11-30';

// Dev fixtures for the Workforce screens. No route or runtime API uses these responses.
export const workforceMock = {
  staff: [
    {
      id: staffId,
      tenantId,
      userId,
      branchId: homeBranchId,
      fullName: 'Nguyễn An',
      phone: '0900000001',
      serviceIds: ['40000000-0000-4000-8000-000000000001'],
      commissionRate: 0.1,
      isActive: true,
    },
  ] satisfies Schemas['Staff'][],
  shifts: [
    {
      id: '51000000-0000-4000-8000-000000000001',
      staffId,
      branchId: hostBranchId,
      date,
      startAt: '2026-11-30T02:00:00Z',
      endAt: '2026-11-30T11:00:00Z',
    },
  ] satisfies Schemas['Shift'][],
  publishedDays: [
    {
      branchId: hostBranchId,
      date,
      revision: 1,
      publishedAt: '2026-11-29T02:00:00Z',
    },
  ] satisfies Schemas['PublishedDay'][],
  commissions: [
    {
      id: '52000000-0000-4000-8000-000000000001',
      appointmentItemId: '71000000-0000-4000-8000-000000000001',
      staffId,
      branchId: hostBranchId,
      baseAmount: 500_000,
      appliedRate: 0.1,
      rateSource: 'STAFF',
      amount: 50_000,
      payPeriod: '2026-12',
      isAdjustment: false,
      originalId: null,
      reversesRecordId: null,
      note: null,
    },
  ] satisfies Schemas['Commission'][],
  shiftOverlap: {
    code: 'SHIFT_OVERLAP',
    message: 'Ca làm trùng với ca đã xếp.',
    requestId: '72000000-0000-4000-8000-000000000002',
  } satisfies Schemas['Error'],
};
