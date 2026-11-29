import { fail } from '../domain/identity';
import type { AdminCatalogPort } from '../application/admin-ports';
export class AdminCatalogClient implements AdminCatalogPort {
  constructor(
    private readonly base = process.env.CATALOG_URL ?? 'http://catalog-service:3102',
    private readonly internal = process.env.INTERNAL_TOKEN ?? '',
  ) {}
  private async get(path: string, token: string) {
    for (let i = 0; i < 2; i++) {
      try {
        const r = await fetch(this.base + path, {
          headers: { authorization: `Bearer ${token}`, 'x-internal-token': this.internal },
          signal: AbortSignal.timeout(3000),
          redirect: 'error',
        });
        if (r.status === 404) fail(404, 'NOT_FOUND', 'Không tìm thấy chi nhánh hoặc spa');
        if (r.status === 403) fail(403, 'FORBIDDEN', 'Không có quyền kiểm tra chi nhánh');
        if (r.ok) return await r.json();
        if (i === 0) continue;
      } catch (e) {
        if (e && typeof e === 'object' && 'status' in e) throw e;
      }
    }
    fail(503, 'DEPENDENCY_UNAVAILABLE', 'Không kết nối được catalog-service');
  }
  async branch(id: string, tenantId: string, token: string) {
    const b = await this.get(`/internal/branches/${id}?tenantId=${tenantId}`, token);
    if (b.id !== id || b.tenantId !== tenantId || b.isActive !== true)
      fail(404, 'NOT_FOUND', 'Chi nhánh không hoạt động hoặc không thuộc spa');
  }
  async usage(tenantId: string, token: string) {
    const b = await this.get(`/internal/tenants/${tenantId}/usage`, token);
    if (!Number.isInteger(b.activeBranches) || b.activeBranches < 0)
      fail(503, 'DEPENDENCY_UNAVAILABLE', 'Dữ liệu catalog không hợp lệ');
    return { activeBranches: b.activeBranches };
  }
}
