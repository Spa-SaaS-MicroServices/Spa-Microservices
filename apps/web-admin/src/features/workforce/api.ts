import type { operations as Catalog } from '@spa/contracts/catalog';
import type { components, operations } from '@spa/contracts/workforce';
import { http } from '../../lib/http';

type Schemas = components['schemas'];
type Json<T> = T extends { content: { 'application/json': infer Body } } ? Body : never;
type Result<Op extends keyof operations> = operations[Op]['responses'] extends { 200: infer Ok }
  ? Json<Ok>
  : operations[Op]['responses'] extends { 201: infer Created }
    ? Json<Created>
    : never;
type CatalogResult<Op extends keyof Catalog> = Catalog[Op]['responses'] extends { 200: infer Ok }
  ? Json<Ok>
  : never;

export type Staff = Schemas['Staff'];
export type StaffInput = Schemas['StaffInput'];
export type Shift = Schemas['Shift'];
export type ShiftInput = Schemas['ShiftInput'];
export type Commission = Schemas['Commission'];
export type Branch = CatalogResult<'listBranches'>['items'][number];
export type Service = CatalogResult<'publicServices'>['items'][number];
export type BranchName = Pick<Branch, 'id' | 'name'>;
export type DateRange = { from: string; to: string };
type Pagination = { page?: number; pageSize?: number };
export type Page<T> = { items: T[]; page: number; pageSize: number; total: number };

function query(path: string, params: Record<string, string | number | undefined>) {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(name, String(value));
  }
  return `${path}?${search}`;
}

const id = encodeURIComponent;
const branchPath = (branchId: string) => `/workforce/branches/${id(branchId)}`;

function write<T>(path: string, method: string, input: object, key: string) {
  return http<T>(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(input),
  });
}

export async function allPages<T>(load: (pagination: Pagination) => Promise<Page<T>>) {
  const first = await load({ page: 1, pageSize: 100 });
  const items = [...first.items];
  const lastPage = Math.ceil(first.total / first.pageSize);
  for (let page = 2; page <= lastPage; page++) {
    const next = await load({ page, pageSize: first.pageSize });
    items.push(...next.items);
  }
  return items;
}

export const workforceApi = {
  staff: (params: Pagination & { branchId?: string }) =>
    http<Result<'listStaff'>>(query('/workforce/staff', params)),
  saveStaff: (input: StaffInput, key: string, staffId?: string) =>
    staffId
      ? write<Result<'updateStaff'>>(`/workforce/staff/${id(staffId)}`, 'PUT', input, key)
      : write<Result<'createStaff'>>('/workforce/staff', 'POST', input, key),
  setActive: (staffId: string, isActive: boolean, key: string) =>
    write<Result<'activateStaff'>>(
      `/workforce/staff/${id(staffId)}/active`,
      'PATCH',
      { isActive },
      key,
    ),
  shifts: (params: DateRange & Pagination & { branchId?: string }) =>
    http<Result<'listShifts'>>(query('/workforce/work-shifts', params)),
  myShifts: (params: DateRange & Pagination) =>
    http<Result<'myShifts'>>(query('/workforce/me/work-shifts', params)),
  saveShift: (input: ShiftInput, key: string, shiftId?: string) =>
    shiftId
      ? write<Result<'updateShift'>>(`/workforce/work-shifts/${id(shiftId)}`, 'PUT', input, key)
      : write<Result<'createShift'>>('/workforce/work-shifts', 'POST', input, key),
  planningDays: (branchId: string, params: DateRange & Pagination) =>
    http<Result<'listWorkforceDays'>>(query(`${branchPath(branchId)}/planning-days`, params)),
  publish: (branchId: string, date: string, key: string) =>
    write<Result<'publishWorkforceDay'>>(
      `${branchPath(branchId)}/planning-days`,
      'POST',
      { date },
      key,
    ),
  commissions: (branchId: string, params: { payPeriod: string } & Pagination) =>
    http<Result<'branchCommissions'>>(query(`${branchPath(branchId)}/commissions`, params)),
  myCommissions: (params: { payPeriod: string } & Pagination) =>
    http<Result<'myCommissions'>>(query('/workforce/me/commissions', params)),
  adjust: (record: Commission, input: Schemas['Adjustment'], key: string) =>
    write<Result<'adjustCommission'>>(
      `${branchPath(record.branchId)}/commissions/${id(record.id)}/adjustments`,
      'POST',
      input,
      key,
    ),
  reverse: (record: Commission, input: Schemas['Reason'], key: string) =>
    write<Result<'reverseAdjustment'>>(
      `${branchPath(record.branchId)}/commissions/${id(record.id)}/reversal`,
      'POST',
      input,
      key,
    ),
};

export const workforceDirectory = {
  branches: () =>
    allPages((pagination) =>
      http<CatalogResult<'listBranches'>>(query('/catalog/branches', pagination)),
    ),
  publicBranches: (tenantId: string) =>
    allPages((pagination) =>
      http<CatalogResult<'publicBranches'>>(
        query(`/catalog/public/tenants/${id(tenantId)}/branches`, pagination),
      ),
    ),
  services: (tenantId: string, branchId: string) =>
    allPages((pagination) =>
      http<CatalogResult<'publicServices'>>(
        query(`/catalog/public/tenants/${id(tenantId)}/services`, { ...pagination, branchId }),
      ),
    ),
};

export async function dispatchBranches(tenantId: string) {
  const [managed, visible] = await Promise.allSettled([
    workforceDirectory.branches(),
    workforceDirectory.publicBranches(tenantId),
  ]);
  if (managed.status === 'rejected' && visible.status === 'rejected') throw managed.reason;
  const branches = new Map<string, Branch>();
  if (visible.status === 'fulfilled') {
    for (const branch of visible.value) branches.set(branch.id, branch);
  }
  if (managed.status === 'fulfilled') {
    for (const branch of managed.value) branches.set(branch.id, branch);
  }
  return [...branches.values()];
}
