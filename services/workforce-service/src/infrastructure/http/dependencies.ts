import type { CallContext, CatalogPort, IdentityPort } from '../../application/scheduling-ports';
import { fail, notFound, tenantStatuses, type TenantStatus } from '../../domain/scheduling';
import { isUuid, readUser, record } from '../access';

function unavailable(service: string): never {
  return fail(503, 'DEPENDENCY_UNAVAILABLE', `Không nhận được dữ liệu hợp lệ từ ${service}`);
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

class InternalHttp {
  private readonly base: string;

  constructor(
    private readonly service: string,
    base: string,
    private readonly token: string,
  ) {
    const url = new URL(base);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error(`URL ${service} không hợp lệ`);
    }
    this.base = url.href.replace(/\/+$/, '');
  }

  async get(path: string, context: CallContext, isPublic = false): Promise<unknown> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-request-id': context.requestId,
    };
    if (!isPublic) {
      headers['x-internal-token'] = this.token;
      if (context.token) headers.authorization = `Bearer ${context.token}`;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await delay(50 + Math.random() * 100);
      let response: Response;
      try {
        response = await fetch(`${this.base}${path}`, {
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
        });
      } catch {
        continue;
      }
      if (response.status === 200) return response.json().catch(() => unavailable(this.service));
      const body = record(await response.json().catch(() => null));
      if (response.status >= 500) continue;
      if (response.status === 404) return null;
      if (response.status === 401) fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
      if (response.status === 403 && body?.code === 'TENANT_SUSPENDED') {
        fail(403, 'TENANT_SUSPENDED', 'Spa đang tạm ngừng hoạt động');
      }
      if (response.status === 403)
        fail(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');
      return unavailable(this.service);
    }
    return unavailable(this.service);
  }
}

function checkedTenant(value: unknown) {
  if (value === null) return null;
  const tenant = record(value);
  if (!tenant || !isUuid(tenant.id) || !tenantStatuses.includes(tenant.status as TenantStatus)) {
    return unavailable('Identity');
  }
  return { id: tenant.id, status: tenant.status as TenantStatus };
}

export class HttpIdentity implements IdentityPort {
  private readonly http: InternalHttp;

  constructor(base: string, token: string) {
    this.http = new InternalHttp('Identity', base, token);
  }

  async accessContext(
    userId: string,
    purpose: 'AUTHORIZATION' | 'STAFF_LOOKUP',
    context: CallContext,
  ) {
    const value = await this.http.get(
      `/internal/access-context/${userId}?purpose=${purpose}`,
      context,
    );
    if (value === null) {
      if (purpose === 'AUTHORIZATION') fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
      return notFound();
    }
    const body = record(value);
    const userFields = record(body?.user);
    const user = userFields && readUser(userFields.id, userFields);
    if (!user || typeof body?.isActive !== 'boolean') return unavailable('Identity');
    const tenant = checkedTenant(body.tenant);
    if ((tenant?.id ?? null) !== user.tenantId) return unavailable('Identity');
    return { user, isActive: body.isActive, tenant };
  }
}

export class HttpCatalog implements CatalogPort {
  private readonly http: InternalHttp;

  constructor(base: string, token: string) {
    this.http = new InternalHttp('Catalog', base, token);
  }

  async branch(tenantId: string, branchId: string, context: CallContext) {
    const value = await this.http.get(
      `/internal/branches/${branchId}?tenantId=${tenantId}`,
      context,
    );
    if (value === null) return notFound();
    const body = record(value);
    if (
      !body ||
      body.id !== branchId ||
      body.tenantId !== tenantId ||
      typeof body.isActive !== 'boolean'
    ) {
      return unavailable('Catalog');
    }
    return { isActive: body.isActive };
  }

  async validateServices(
    tenantId: string,
    branchId: string,
    ids: readonly string[],
    context: CallContext,
  ) {
    for (let offset = 0; offset < ids.length; offset += 8) {
      await Promise.all(
        ids.slice(offset, offset + 8).map(async (id) => {
          const value = await this.http.get(
            `/public/tenants/${tenantId}/services/${id}?branchId=${branchId}`,
            context,
            true,
          );
          if (value === null) return notFound();
          const service = record(value);
          if (
            !service ||
            service.id !== id ||
            service.tenantId !== tenantId ||
            typeof service.isActive !== 'boolean'
          ) {
            return unavailable('Catalog');
          }
          if (!service.isActive) notFound();
        }),
      );
    }
  }

  async publicBranchExists(tenantId: string, branchId: string, context: CallContext) {
    const pageSize = 100;
    for (let page = 1; ; page++) {
      const value = await this.http.get(
        `/public/tenants/${tenantId}/branches?page=${page}&pageSize=${pageSize}`,
        context,
        true,
      );
      if (value === null) return false;
      const body = record(value);
      if (
        !body ||
        !Array.isArray(body.items) ||
        body.page !== page ||
        body.pageSize !== pageSize ||
        typeof body.total !== 'number' ||
        !Number.isSafeInteger(body.total) ||
        body.total < 0
      ) {
        return unavailable('Catalog');
      }
      const branches = body.items.map((item: unknown) => {
        const branch = record(item);
        if (
          !branch ||
          !isUuid(branch.id) ||
          branch.tenantId !== tenantId ||
          typeof branch.isActive !== 'boolean'
        ) {
          return unavailable('Catalog');
        }
        return branch;
      });
      if (branches.some((branch) => branch.id === branchId && branch.isActive)) return true;
      if (!branches.length || page * pageSize >= body.total) return false;
    }
  }
}
