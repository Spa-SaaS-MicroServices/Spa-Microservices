import { afterEach, describe, expect, it, vi } from 'vitest';

const http = vi.fn();
vi.mock('../../lib/http', () => ({ http: (...args: unknown[]) => http(...args) }));
const { catalogApi, withQuery } = await import('./api');
type BranchPage = Awaited<ReturnType<typeof catalogApi.listBranches>>;
type DayPage = Awaited<ReturnType<typeof catalogApi.listPublishedDays>>;

const branchId = '20000000-0000-4000-8000-000000000001';
// Mirrors the contract example; compile-time check that list types are not `never`.
const branchPage: BranchPage = {
  items: [
    {
      id: branchId,
      tenantId: '10000000-0000-4000-8000-000000000001',
      name: 'Chi nhánh Quận 1',
      address: 'Quận 1, TP. Hồ Chí Minh',
      lat: null,
      lng: null,
      openingHours: [{ dayOfWeek: 1, open: '09:00', close: '18:00' }],
      holidays: [],
      isActive: true,
    },
  ],
  page: 1,
  pageSize: 20,
  total: 1,
};
const dayPage: DayPage = {
  items: [{ branchId, date: '2026-11-16', revision: 1, publishedAt: '2026-11-16T02:00:00Z' }],
  page: 1,
  pageSize: 20,
  total: 1,
};

afterEach(() => http.mockReset());

describe('catalog admin adapter', () => {
  it('builds list URLs without empty filters', async () => {
    http.mockResolvedValue(branchPage);
    await expect(catalogApi.listBranches({ page: 2, q: '', branchId: undefined })).resolves.toBe(
      branchPage,
    );
    expect(http).toHaveBeenCalledWith('/catalog/branches?page=2');
    expect(withQuery('/x', { q: 'Quận 1 & 3' })).toBe('/x?q=Qu%E1%BA%ADn+1+%26+3');
  });

  it('sends mutations as JSON with the caller Idempotency-Key', async () => {
    http.mockResolvedValue({});
    await catalogApi.setResourceStatus('a/b', 'MAINTENANCE', 'key-12345678');
    expect(http).toHaveBeenCalledWith('/catalog/resources/a%2Fb/status', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-12345678' },
      body: JSON.stringify({ status: 'MAINTENANCE' }),
    });
    await catalogApi.setRequirements(
      '40000000-0000-4000-8000-000000000001',
      { items: [{ resourceTypeId: '61000000-0000-4000-8000-000000000001', quantity: 1 }] },
      'key-abcdefgh',
    );
    expect(http).toHaveBeenLastCalledWith(
      '/catalog/services/40000000-0000-4000-8000-000000000001/resource-requirements',
      expect.objectContaining({ method: 'PUT' }),
    );
  });

  it('publishes a branch day and lists published days with the required range', async () => {
    http.mockResolvedValueOnce(dayPage.items[0]).mockResolvedValueOnce(dayPage);
    await catalogApi.publishDay(branchId, '2026-11-16', 'publish-0001');
    expect(http).toHaveBeenCalledWith(`/catalog/branches/${branchId}/planning-days`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'publish-0001' },
      body: JSON.stringify({ date: '2026-11-16' }),
    });
    await expect(
      catalogApi.listPublishedDays(branchId, { from: '2026-11-16', to: '2026-11-17' }),
    ).resolves.toBe(dayPage);
    expect(http).toHaveBeenLastCalledWith(
      `/catalog/branches/${branchId}/planning-days?from=2026-11-16&to=2026-11-17`,
    );
  });

  it('propagates API errors (409/403/503) to the screen unchanged', async () => {
    const error = Object.assign(new Error('Ngày đã được công bố'), {
      status: 409,
      code: 'PLANNING_DAY_PUBLISHED',
    });
    http.mockRejectedValue(error);
    await expect(catalogApi.publishDay(branchId, '2026-11-16', 'publish-0002')).rejects.toBe(error);
  });
});
