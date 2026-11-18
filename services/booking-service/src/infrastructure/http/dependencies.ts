import type {
  AccessContext,
  CallContext,
  CatalogPlanningPort,
  CounterScope,
  CustomerSnapshot,
  IdentityPort,
  Page,
  TenantInfo,
  WorkforcePlanningPort,
} from '../../application/ports';
import { fail } from '../../domain/errors';
import type {
  CatalogPlanningSnapshot,
  PlanningScope,
  StaffPlanningSnapshot,
} from '../../domain/planning';
import {
  accessContextFromContract,
  catalogPlanningFromContract,
  customerFromContract,
  staffPlanningFromContract,
  tenantFromContract,
  type AccessContextDto,
  type CatalogPlanningDto,
  type CustomerDto,
  type StaffPlanningDto,
  type TenantDto,
} from '../dependencies/contract-mappers';

/**
 * Adapter HTTP nội bộ theo contracts README: X-Internal-Token + Bearer JWT gốc của actor (nếu
 * có) + x-request-id; timeout 3s; GET retry đúng 1 lần có jitter, mutation không retry; lỗi
 * mạng/5xx/body sai hợp đồng → 503 DEPENDENCY_UNAVAILABLE, không giả dữ liệu rỗng. Không đi theo
 * redirect để không lộ token nội bộ. Service chỉ dùng URL Docker nội bộ (không qua gateway).
 */
const DEFAULT_TIMEOUT_MS = 3000;
const GET_ATTEMPTS = 2;
const RETRY_BASE_MS = 50;
const RETRY_JITTER_MS = 100;
const MIN_TOKEN_LENGTH = 32;

export interface InternalHttpConfig {
  readonly internalToken: string;
  readonly timeoutMs?: number;
}

interface RequestOptions {
  readonly method?: 'GET' | 'POST';
  readonly query?: Record<string, string>;
  readonly body?: unknown;
  readonly idempotencyKey?: string;
  /** Map 4xx theo ngữ cảnh endpoint (ví dụ 404 của branch khác 404 của hồ sơ khách). */
  readonly notFound: string;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function unavailable(service: string): never {
  return fail(503, 'DEPENDENCY_UNAVAILABLE', `Không kết nối được ${service}, vui lòng thử lại`);
}

/** Body sai hợp đồng (thiếu field/sai kiểu) là lỗi phụ thuộc, không đoán dữ liệu. */
function mapped<T>(service: string, map: () => T): T {
  try {
    return map();
  } catch (error) {
    if (error instanceof Error && error.name === 'BookingError') throw error;
    return fail(503, 'DEPENDENCY_UNAVAILABLE', `Dữ liệu từ ${service} không đúng hợp đồng`);
  }
}

export class InternalServiceClient {
  private readonly timeoutMs: number;

  constructor(
    readonly service: string,
    private readonly baseUrl: string,
    private readonly config: InternalHttpConfig,
  ) {
    if (config.internalToken.length < MIN_TOKEN_LENGTH)
      throw new Error('INTERNAL_TOKEN phải dài ít nhất 32 ký tự');
    if (!/^https?:\/\/[^/]+/.test(baseUrl)) throw new Error(`URL ${service} không hợp lệ`);
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async request(path: string, context: CallContext, options: RequestOptions): Promise<unknown> {
    const method = options.method ?? 'GET';
    const search = options.query ? `?${new URLSearchParams(options.query)}` : '';
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-internal-token': this.config.internalToken,
      'x-request-id': context.requestId,
    };
    if (context.bearerToken) headers.authorization = `Bearer ${context.bearerToken}`;
    if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    const attempts = method === 'GET' ? GET_ATTEMPTS : 1;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}${path}${search}`, {
          method,
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          signal: AbortSignal.timeout(this.timeoutMs),
          redirect: 'error',
        });
      } catch {
        if (attempt < attempts) await delay(RETRY_BASE_MS + Math.random() * RETRY_JITTER_MS);
        continue;
      }
      if (response.status >= 500) {
        await response.body?.cancel();
        if (attempt < attempts) await delay(RETRY_BASE_MS + Math.random() * RETRY_JITTER_MS);
        continue;
      }
      if (response.status === 200 || response.status === 201)
        return response.json().catch(() => unavailable(this.service));
      return this.rejected(response, options.notFound);
    }
    return unavailable(this.service);
  }

  private async rejected(response: Response, notFound: string): Promise<never> {
    const body: unknown = await response.json().catch(() => null);
    const code = isRecord(body) ? body.code : null;
    switch (response.status) {
      case 401:
        return fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
      case 403:
        if (code === 'TENANT_SUSPENDED')
          return fail(403, 'TENANT_SUSPENDED', 'Spa đang tạm ngừng nhận lịch hẹn mới');
        return fail(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');
      case 404:
        return fail(404, 'NOT_FOUND', notFound);
      case 409:
        if (code === 'PLANNING_DAY_NOT_PUBLISHED')
          return fail(409, 'PLANNING_DAY_NOT_PUBLISHED', 'Ngày này chưa được công bố lịch');
        if (code === 'IDEMPOTENCY_CONFLICT')
          return fail(409, 'IDEMPOTENCY_CONFLICT', 'Mã yêu cầu đã được dùng cho nội dung khác');
        if (code === 'REQUEST_IN_PROGRESS')
          return fail(409, 'REQUEST_IN_PROGRESS', 'Yêu cầu đang được xử lý, vui lòng chờ');
        return unavailable(this.service);
      default:
        // 400/429/khác: booking đã tự kiểm input nên đây là lệch hợp đồng giữa hai service.
        return unavailable(this.service);
    }
  }
}

const planningPath = (scope: PlanningScope) =>
  `/internal/branches/${encodeURIComponent(scope.branchId)}/planning-days/${encodeURIComponent(scope.date)}`;

/** GET catalog-service /internal/branches/{branchId}/planning-days/{date}?tenantId= */
export class HttpCatalogPlanning implements CatalogPlanningPort {
  constructor(private readonly client: InternalServiceClient) {}
  async publishedDay(scope: PlanningScope, context: CallContext): Promise<CatalogPlanningSnapshot> {
    const body = await this.client.request(planningPath(scope), context, {
      query: { tenantId: scope.tenantId },
      notFound: 'Không tìm thấy chi nhánh',
    });
    return mapped(this.client.service, () =>
      catalogPlanningFromContract(body as CatalogPlanningDto),
    );
  }
}

/** GET workforce-service /internal/branches/{branchId}/planning-days/{date}?tenantId= */
export class HttpWorkforcePlanning implements WorkforcePlanningPort {
  constructor(private readonly client: InternalServiceClient) {}
  async publishedDay(scope: PlanningScope, context: CallContext): Promise<StaffPlanningSnapshot> {
    const body = await this.client.request(planningPath(scope), context, {
      query: { tenantId: scope.tenantId },
      notFound: 'Không tìm thấy chi nhánh',
    });
    return mapped(this.client.service, () => staffPlanningFromContract(body as StaffPlanningDto));
  }
}

function customer(service: string, body: unknown): CustomerSnapshot {
  return mapped(service, () => {
    const dto = body as CustomerDto;
    if (!isRecord(dto) || typeof dto.id !== 'string' || typeof dto.phone !== 'string')
      throw new TypeError('customer');
    return customerFromContract(dto);
  });
}

/** identity-service nội bộ: access-context, tenant, hồ sơ khách (ADR11/ADR14). */
export class HttpIdentity implements IdentityPort {
  constructor(private readonly client: InternalServiceClient) {}

  async accessContext(userId: string, context: CallContext): Promise<AccessContext> {
    try {
      const body = await this.client.request(
        `/internal/access-context/${encodeURIComponent(userId)}`,
        context,
        { query: { purpose: 'AUTHORIZATION' }, notFound: 'Phiên đăng nhập không hợp lệ' },
      );
      return mapped(this.client.service, () => {
        const dto = body as AccessContextDto;
        if (!isRecord(dto) || !isRecord(dto.user) || typeof dto.isActive !== 'boolean')
          throw new TypeError('access-context');
        return accessContextFromContract(dto);
      });
    } catch (error) {
      // Tài khoản không còn (404) nghĩa là phiên không hợp lệ, không phải "không tìm thấy".
      if (error instanceof Error && 'status' in error && error.status === 404)
        fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
      throw error;
    }
  }

  async tenant(tenantId: string, context: CallContext): Promise<TenantInfo> {
    const body = await this.client.request(
      `/internal/tenants/${encodeURIComponent(tenantId)}`,
      context,
      { notFound: 'Không tìm thấy spa' },
    );
    return mapped(this.client.service, () => {
      if (!isRecord(body) || typeof body.status !== 'string') throw new TypeError('tenant');
      return tenantFromContract(body as TenantDto);
    });
  }

  async customer(
    customerId: string,
    scope: CounterScope | null,
    context: CallContext,
  ): Promise<CustomerSnapshot> {
    const body = await this.client.request(
      `/internal/customers/${encodeURIComponent(customerId)}`,
      context,
      {
        query: scope
          ? { tenantId: scope.tenantId, branchId: scope.branchId, phone: scope.phone }
          : undefined,
        notFound: 'Không tìm thấy hồ sơ khách trong phạm vi được phép',
      },
    );
    return customer(this.client.service, body);
  }

  async searchCustomers(
    query: {
      readonly tenantId: string;
      readonly branchId: string;
      readonly phone: string;
      readonly page: number;
      readonly pageSize: number;
    },
    context: CallContext,
  ): Promise<Page<CustomerSnapshot>> {
    const body = await this.client.request('/internal/customers', context, {
      query: {
        tenantId: query.tenantId,
        branchId: query.branchId,
        q: query.phone,
        page: String(query.page),
        pageSize: String(query.pageSize),
      },
      notFound: 'Không tìm thấy khách',
    });
    return mapped(this.client.service, () => {
      if (!isRecord(body) || !Array.isArray(body.items)) throw new TypeError('page');
      return {
        items: body.items.map((item) => customer(this.client.service, item)),
        page: Number(body.page),
        pageSize: Number(body.pageSize),
        total: Number(body.total),
      };
    });
  }

  async createWalkIn(
    input: { readonly fullName: string; readonly phone: string },
    idempotencyKey: string,
    context: CallContext,
  ): Promise<CustomerSnapshot> {
    const body = await this.client.request('/internal/walk-in-customers', context, {
      method: 'POST',
      body: { fullName: input.fullName, phone: input.phone },
      idempotencyKey,
      notFound: 'Không tìm thấy chi nhánh',
    });
    return customer(this.client.service, body);
  }
}
