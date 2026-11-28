import { afterEach, describe, expect, it, vi } from 'vitest';

const http = vi.fn();
vi.mock('../../lib/http', () => ({ http: (...args: unknown[]) => http(...args) }));
const { catalogApi, publicCatalogApi, withQuery } = await import('./api');
type BranchPage = Awaited<ReturnType<typeof catalogApi.listBranches>>;
type ServicePage = Awaited<ReturnType<typeof publicCatalogApi.services>>;

const tenantId = '10000000-0000-4000-8000-000000000001';
const branchId = '20000000-0000-4000-8000-000000000001';
// Compile-time checks that list types resolve from the generated contract (not `never`).
const branchPage: BranchPage = {
  items: [
    {
      id: branchId,
      tenantId,
      name: 'Chi nhánh Quận 1',
      address: 'Quận 1',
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
const servicePage: ServicePage = {
  items: [
    {
      id: '40000000-0000-4000-8000-000000000001',
      tenantId,
      categoryId: null,
      name: 'Massage',
      description: null,
      durationMinutes: 60,
      basePrice: 500000,
      imageUrl: null,
      isActive: true,
    },
  ],
  page: 1,
  pageSize: 20,
  total: 1,
};

afterEach(() => http.mockReset());

describe('catalog adapter', () => {
  it('builds list URLs without empty filters and encodes search text', async () => {
    http.mockResolvedValue(branchPage);
    await expect(catalogApi.listBranches({ page: 2, q: '', branchId: undefined })).resolves.toBe(
      branchPage,
    );
    expect(http).toHaveBeenCalledWith('/catalog/branches?page=2');
    expect(withQuery('/x', { q: 'Quận 1 & 3' })).toBe('/x?q=Qu%E1%BA%ADn+1+%26+3');
  });

  it('sends mutations as JSON with the caller Idempotency-Key and encoded ids', async () => {
    http.mockResolvedValue({});
    await catalogApi.setResourceStatus('a/b', 'MAINTENANCE', 'key-12345678');
    expect(http).toHaveBeenCalledWith('/catalog/resources/a%2Fb/status', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-12345678' },
      body: JSON.stringify({ status: 'MAINTENANCE' }),
    });
    await catalogApi.publishDay(branchId, '2026-11-16', 'publish-0001');
    expect(http).toHaveBeenLastCalledWith(`/catalog/branches/${branchId}/planning-days`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'publish-0001' },
      body: JSON.stringify({ date: '2026-11-16' }),
    });
    await catalogApi.listPublishedDays(branchId, { from: '2026-11-16', to: '2026-11-17' });
    expect(http).toHaveBeenLastCalledWith(
      `/catalog/branches/${branchId}/planning-days?from=2026-11-16&to=2026-11-17`,
    );
  });

  it('reads the public storefront by tenantId with the required branchId', async () => {
    http.mockResolvedValue(servicePage);
    await publicCatalogApi.spas();
    expect(http).toHaveBeenCalledWith('/identity/public/tenants');
    await publicCatalogApi.branches(tenantId);
    expect(http).toHaveBeenLastCalledWith(`/catalog/public/tenants/${tenantId}/branches`);
    await expect(publicCatalogApi.services(tenantId, { branchId, q: 'massage' })).resolves.toBe(
      servicePage,
    );
    expect(http).toHaveBeenLastCalledWith(
      `/catalog/public/tenants/${tenantId}/services?branchId=${branchId}&q=massage`,
    );
    await publicCatalogApi.service(tenantId, servicePage.items[0].id, branchId);
    expect(http).toHaveBeenLastCalledWith(
      `/catalog/public/tenants/${tenantId}/services/${servicePage.items[0].id}?branchId=${branchId}`,
    );
  });

  it('propagates API errors unchanged to screens', async () => {
    const error = Object.assign(new Error('Ngày đã được công bố'), {
      status: 409,
      code: 'PLANNING_DAY_PUBLISHED',
    });
    http.mockRejectedValue(error);
    await expect(catalogApi.publishDay(branchId, '2026-11-16', 'publish-0002')).rejects.toBe(error);
  });
});
