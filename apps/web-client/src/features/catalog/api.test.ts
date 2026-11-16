import { afterEach, describe, expect, it, vi } from 'vitest';

const http = vi.fn();
vi.mock('../../lib/http', () => ({ http: (...args: unknown[]) => http(...args) }));
const { publicCatalogApi } = await import('./api');
type ServicePage = Awaited<ReturnType<typeof publicCatalogApi.services>>;

const tenantId = '10000000-0000-4000-8000-000000000001';
const branchId = '20000000-0000-4000-8000-000000000001';
const page: ServicePage = {
  items: [
    {
      id: '40000000-0000-4000-8000-000000000001',
      tenantId,
      categoryId: null,
      name: 'Massage thư giãn 60 phút',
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

describe('public catalog adapter', () => {
  it('lists branches and services of the selected spa by tenantId', async () => {
    http.mockResolvedValue(page);
    await publicCatalogApi.branches(tenantId);
    expect(http).toHaveBeenCalledWith(`/catalog/public/tenants/${tenantId}/branches`);
    await expect(publicCatalogApi.services(tenantId, { branchId, q: 'massage' })).resolves.toBe(
      page,
    );
    expect(http).toHaveBeenLastCalledWith(
      `/catalog/public/tenants/${tenantId}/services?branchId=${branchId}&q=massage`,
    );
  });

  it('reads service detail with the required branchId', async () => {
    http.mockResolvedValue(page.items[0]);
    const service = await publicCatalogApi.service(tenantId, page.items[0].id, branchId);
    expect(service).not.toHaveProperty('commissionRate');
    expect(http).toHaveBeenCalledWith(
      `/catalog/public/tenants/${tenantId}/services/${page.items[0].id}?branchId=${branchId}`,
    );
  });
});
