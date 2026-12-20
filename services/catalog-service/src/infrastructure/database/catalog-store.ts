import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import type {
  AuditEntry,
  CatalogStore,
  CatalogTx,
  IdempotencyRequest,
  ListFilter,
  Named,
  NamedKind,
  Outcome,
  Page,
  PageQuery,
  PublishedDay,
  Service,
} from '../../application/ports';
import { buildSnapshotFromDatabase } from './planning-source';
import {
  fail,
  type Branch,
  type BranchConfig,
  type CatalogPlanning,
  type Requirement,
  type Resource,
  type ResourceStatus,
  type ServiceConfig,
} from '../../domain/catalog';

/** contracts README: idempotency retention 24h. */
const IDEMPOTENCY_TTL = '24 hours';
const tables: Record<NamedKind, string> = {
  category: 'service_category',
  resourceType: 'resource_type',
};

type Row = Record<string, unknown>;
const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const branchDto = (row: Row): Branch => ({
  id: row.id as string,
  tenantId: row.tenant_id as string,
  name: row.name as string,
  address: row.address as string,
  lat: num(row.lat),
  lng: num(row.lng),
  openingHours: row.opening_hours as Branch['openingHours'],
  holidays: row.holidays as string[],
  isActive: row.is_active as boolean,
});
const namedDto = (row: Row): Named => ({
  id: row.id as string,
  name: row.name as string,
  isActive: row.is_active as boolean,
});
const serviceDto = (row: Row): Service => ({
  id: row.id as string,
  tenantId: row.tenant_id as string,
  categoryId: (row.category_id as string | null) ?? null,
  name: row.name as string,
  description: (row.description as string | null) ?? null,
  durationMinutes: row.duration_minutes as number,
  basePrice: basePrice(row),
  commissionRate: num(row.commission_rate),
  imageUrl: (row.image_url as string | null) ?? null,
  isActive: row.is_active as boolean,
});
/** Mỗi service luôn có kỳ giá; thiếu là lỗi toàn vẹn (503 + log), không hiển thị giá 0. */
function basePrice(row: Row): number {
  if (row.base_price === null || row.base_price === undefined)
    throw new Error(`service ${String(row.id)} has no base price period`);
  return Number(row.base_price);
}
const dayDto = (row: Row): PublishedDay => ({
  branchId: row.branch_id as string,
  date: row.date as string,
  revision: row.revision as number,
  publishedAt: new Date(row.published_at as string).toISOString(),
});
const resourceDto = (row: Row): Resource => ({
  id: row.id as string,
  tenantId: row.tenant_id as string,
  branchId: row.branch_id as string,
  typeId: row.type_id as string,
  name: row.name as string,
  status: row.status as ResourceStatus,
  isActive: row.is_active as boolean,
});

/** Map DB constraint violations to contract errors; anything else bubbles to 503. */
/** Thông báo theo unique index (migration UniqueCatalogNames); mặc định cho nhóm/loại. */
const DUPLICATE_MESSAGES: Record<string, string> = {
  resource_branch_name: 'Tên tài nguyên đã có ở chi nhánh này (kể cả tài nguyên đã ẩn)',
  service_name: 'Tên dịch vụ đã tồn tại trong spa (kể cả dịch vụ đã ẩn)',
};

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const code =
      error instanceof QueryFailedError ? (error.driverError as { code?: string }).code : null;
    if (code === '23505') {
      const constraint = (error as QueryFailedError & { driverError: { constraint?: string } })
        .driverError.constraint;
      fail(409, 'CONFLICT', DUPLICATE_MESSAGES[constraint ?? ''] ?? 'Tên đã tồn tại trong spa');
    }
    if (code === '23503') fail(404, 'NOT_FOUND', 'Không tìm thấy dữ liệu liên quan');
    if (code === '23P01') fail(409, 'CONFLICT', 'Dữ liệu vừa thay đổi, vui lòng thử lại');
    throw error;
  }
}

const SERVICE_SELECT = `
  SELECT s.*, p.amount AS base_price FROM service s
  LEFT JOIN LATERAL (
    SELECT amount FROM service_price sp
    WHERE sp.tenant_id = s.tenant_id AND sp.service_id = s.id
    -- Kỳ hiệu lực tại $1; nếu clock lệch trước kỳ mới nhất thì lấy kỳ đang mở.
    ORDER BY (sp.effective_from <= $1 AND (sp.effective_to IS NULL OR sp.effective_to > $1)) DESC,
      (sp.effective_to IS NULL) DESC, sp.effective_from DESC
    LIMIT 1
  ) p ON true`;

export class CatalogTransaction implements CatalogTx {
  async assertBranchCapacity(limit: number) {
    await this.manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `branch-quota:${this.tenantId}`,
    ]);
    const [r] = await this.manager.query(
      'SELECT count(*)::int AS count FROM branch WHERE tenant_id=$1 AND is_active',
      [this.tenantId],
    );
    if (r.count >= limit)
      fail(409, 'PLAN_LIMIT_EXCEEDED', 'Đã đạt giới hạn chi nhánh đang hoạt động của gói');
  }
  constructor(
    protected readonly manager: EntityManager,
    protected readonly tenantId: string,
    protected readonly userId: string | null,
  ) {}

  protected async page<T>(
    sql: string,
    params: unknown[],
    filter: { page: number; pageSize: number },
    map: (row: Row) => T,
    order = 'created_at, id',
  ): Promise<Page<T>> {
    const [{ total }] = await this.manager.query(
      `SELECT count(*)::int AS total FROM (${sql}) t`,
      params,
    );
    const n = params.length;
    const rows: Row[] = await this.manager.query(
      `SELECT * FROM (${sql}) t ORDER BY ${order} LIMIT $${n + 1} OFFSET $${n + 2}`,
      [...params, filter.pageSize, (filter.page - 1) * filter.pageSize],
    );
    return { items: rows.map(map), page: filter.page, pageSize: filter.pageSize, total };
  }

  async idempotent<T>(
    request: IdempotencyRequest,
    work: () => Promise<Outcome<T>>,
  ): Promise<Outcome<T>> {
    const identity = [request.actorId, request.operation, request.key];
    // Không chờ khóa: request trùng key đang chạy → 409 ngay thay vì treo.
    const [lock] = await this.manager.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired',
      [JSON.stringify(identity)],
    );
    if (!lock.acquired) fail(409, 'REQUEST_IN_PROGRESS', 'Yêu cầu đang được xử lý, vui lòng chờ');
    const [record] = await this.manager.query(
      `SELECT id, request_hash, state, response_status, response_body, expires_at > now() AS live
       FROM idempotency_record WHERE actor_id = $1 AND operation = $2 AND key = $3 FOR UPDATE`,
      identity,
    );
    if (record?.live) {
      if (record.request_hash !== request.hash)
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Mã yêu cầu đã được dùng cho nội dung khác');
      if (record.state !== 'DONE') fail(409, 'REQUEST_IN_PROGRESS', 'Yêu cầu đang được xử lý');
      return { status: record.response_status, body: record.response_body as T };
    }
    if (record)
      await this.manager.query(
        `UPDATE idempotency_record SET request_hash = $2, state = 'PENDING', response_status = NULL,
           response_body = NULL, expires_at = now() + interval '${IDEMPOTENCY_TTL}' WHERE id = $1`,
        [record.id, request.hash],
      );
    else
      await this.manager.query(
        `INSERT INTO idempotency_record (actor_id, operation, key, request_hash, state, expires_at)
         VALUES ($1, $2, $3, $4, 'PENDING', now() + interval '${IDEMPOTENCY_TTL}')`,
        [...identity, request.hash],
      );
    const outcome = await work();
    await this.manager.query(
      `UPDATE idempotency_record SET state = 'DONE', response_status = $4, response_body = $5::jsonb
       WHERE actor_id = $1 AND operation = $2 AND key = $3`,
      [...identity, outcome.status, JSON.stringify(outcome.body ?? null)],
    );
    return outcome;
  }

  async audit(entry: AuditEntry): Promise<void> {
    await this.manager.query(
      `INSERT INTO audit_log (tenant_id, actor_id, action, entity_type, entity_id, before_data,
         after_data, request_id) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)`,
      [
        this.tenantId,
        this.userId,
        entry.action,
        entry.entityType,
        entry.entityId,
        entry.before === null ? null : JSON.stringify(entry.before),
        entry.after === null ? null : JSON.stringify(entry.after),
        entry.requestId,
      ],
    );
  }

  // ---------- branch ----------
  listBranches(filter: ListFilter, onlyActive = false) {
    const params: unknown[] = [this.tenantId];
    let sql = 'SELECT * FROM branch WHERE tenant_id = $1';
    if (onlyActive) sql += ' AND is_active';
    if (filter.branchId) sql += ` AND id = $${params.push(filter.branchId)}`;
    if (filter.q) sql += ` AND name ILIKE $${params.push(like(filter.q))}`;
    return this.page(sql, params, filter, branchDto);
  }
  async branch(id: string, lock = false) {
    const [row] = await this.manager.query(
      `SELECT * FROM branch WHERE tenant_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`,
      [this.tenantId, id],
    );
    return row ? branchDto(row) : null;
  }
  insertBranch(input: BranchConfig) {
    return guarded(async () => {
      const [row] = await this.manager.query(
        `INSERT INTO branch (tenant_id, name, address, lat, lng, opening_hours, holidays)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb) RETURNING *`,
        [
          this.tenantId,
          input.name,
          input.address,
          input.lat,
          input.lng,
          JSON.stringify(input.openingHours),
          JSON.stringify(input.holidays),
        ],
      );
      return branchDto(row);
    });
  }
  updateBranch(id: string, input: Partial<BranchConfig> & { isActive?: boolean }) {
    return guarded(async () => {
      const [rows] = await this.manager.query(
        `UPDATE branch SET
           name = COALESCE($3, name), address = COALESCE($4, address),
           lat = CASE WHEN $5::boolean THEN $6::numeric ELSE lat END,
           lng = CASE WHEN $5::boolean THEN $7::numeric ELSE lng END,
           opening_hours = COALESCE($8::jsonb, opening_hours), holidays = COALESCE($9::jsonb, holidays),
           is_active = COALESCE($10, is_active), updated_at = now(), version = version + 1
         WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        [
          this.tenantId,
          id,
          input.name ?? null,
          input.address ?? null,
          'lat' in input || 'lng' in input,
          input.lat ?? null,
          input.lng ?? null,
          input.openingHours ? JSON.stringify(input.openingHours) : null,
          input.holidays ? JSON.stringify(input.holidays) : null,
          input.isActive ?? null,
        ],
      );
      return rows[0] ? branchDto(rows[0]) : fail(404, 'NOT_FOUND', 'Không tìm thấy chi nhánh');
    });
  }

  // ---------- category / resource type ----------
  listNamed(kind: NamedKind, filter: ListFilter) {
    const params: unknown[] = [this.tenantId];
    let sql = `SELECT * FROM ${tables[kind]} WHERE tenant_id = $1`;
    if (filter.q) sql += ` AND name ILIKE $${params.push(like(filter.q))}`;
    return this.page(sql, params, filter, namedDto);
  }
  async named(kind: NamedKind, id: string, lock = false) {
    const [row] = await this.manager.query(
      `SELECT * FROM ${tables[kind]} WHERE tenant_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`,
      [this.tenantId, id],
    );
    return row ? namedDto(row) : null;
  }
  insertNamed(kind: NamedKind, name: string) {
    return guarded(async () => {
      const [row] = await this.manager.query(
        `INSERT INTO ${tables[kind]} (tenant_id, name) VALUES ($1, $2) RETURNING *`,
        [this.tenantId, name],
      );
      return namedDto(row);
    });
  }
  updateNamed(kind: NamedKind, id: string, input: { name?: string; isActive?: boolean }) {
    return guarded(async () => {
      const [rows] = await this.manager.query(
        `UPDATE ${tables[kind]} SET name = COALESCE($3, name), is_active = COALESCE($4, is_active),
           updated_at = now(), version = version + 1
         WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        [this.tenantId, id, input.name ?? null, input.isActive ?? null],
      );
      return rows[0] ? namedDto(rows[0]) : fail(404, 'NOT_FOUND', 'Không tìm thấy dữ liệu');
    });
  }

  // ---------- service + price ----------
  listServices(filter: ListFilter, at: Date, onlyActive = false) {
    const params: unknown[] = [at, this.tenantId];
    let sql = `${SERVICE_SELECT} WHERE s.tenant_id = $2`;
    if (onlyActive)
      sql += ` AND s.is_active AND (s.category_id IS NULL OR EXISTS (
        SELECT 1 FROM service_category c WHERE c.tenant_id = s.tenant_id AND c.id = s.category_id
          AND c.is_active))`;
    if (filter.q) sql += ` AND s.name ILIKE $${params.push(like(filter.q))}`;
    return this.page(sql, params, filter, serviceDto);
  }
  async service(id: string, at: Date, lock = false) {
    if (lock)
      await this.manager.query(
        'SELECT 1 FROM service WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
        [this.tenantId, id],
      );
    const [row] = await this.manager.query(
      `${SERVICE_SELECT} WHERE s.tenant_id = $2 AND s.id = $3`,
      [at, this.tenantId, id],
    );
    return row ? serviceDto(row) : null;
  }
  private async openPrice(serviceId: string, amount: number, at: Date, actorId: string) {
    await this.manager.query(
      `INSERT INTO service_price (tenant_id, service_id, amount, effective_from, changed_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [this.tenantId, serviceId, amount, at, actorId],
    );
  }
  insertService(input: ServiceConfig, at: Date, actorId: string) {
    return guarded(async () => {
      const [row] = await this.manager.query(
        `INSERT INTO service (tenant_id, category_id, name, description, image_url, duration_minutes,
           commission_rate) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [
          this.tenantId,
          input.categoryId,
          input.name,
          input.description,
          input.imageUrl,
          input.durationMinutes,
          input.commissionRate,
        ],
      );
      await this.openPrice(row.id, input.basePrice, at, actorId);
      return (await this.service(row.id, at)) as Service;
    });
  }
  updateService(
    id: string,
    input: Partial<ServiceConfig> & { isActive?: boolean },
    at: Date,
    actorId: string,
  ) {
    return guarded(async () => {
      const full = 'name' in input;
      const [rows] = await this.manager.query(
        `UPDATE service SET
           category_id = CASE WHEN $3::boolean THEN $4::uuid ELSE category_id END,
           name = COALESCE($5, name),
           description = CASE WHEN $3::boolean THEN $6 ELSE description END,
           image_url = CASE WHEN $3::boolean THEN $7 ELSE image_url END,
           duration_minutes = COALESCE($8, duration_minutes),
           commission_rate = CASE WHEN $3::boolean THEN $9::numeric ELSE commission_rate END,
           is_active = COALESCE($10, is_active), updated_at = now(), version = version + 1
         WHERE tenant_id = $1 AND id = $2 RETURNING id`,
        [
          this.tenantId,
          id,
          full,
          input.categoryId ?? null,
          input.name ?? null,
          input.description ?? null,
          input.imageUrl ?? null,
          input.durationMinutes ?? null,
          input.commissionRate ?? null,
          input.isActive ?? null,
        ],
      );
      if (!rows[0]) fail(404, 'NOT_FOUND', 'Không tìm thấy dịch vụ');
      let effective = at;
      if (input.basePrice !== undefined) {
        // So với kỳ đang mở (đã khóa cùng service row), không với giá tại clock của instance.
        const [open] = await this.manager.query(
          `SELECT id, amount, effective_from FROM service_price
           WHERE tenant_id = $1 AND service_id = $2 AND effective_to IS NULL FOR UPDATE`,
          [this.tenantId, id],
        );
        if (!open || Number(open.amount) !== input.basePrice) {
          // Kỳ mới luôn bắt đầu sau kỳ cũ kể cả khi clock instance lệch lùi.
          const from = open ? new Date(open.effective_from).getTime() : 0;
          if (from >= at.getTime()) effective = new Date(from + 1);
          if (open)
            await this.manager.query(
              `UPDATE service_price SET effective_to = $3 WHERE tenant_id = $1 AND id = $2`,
              [this.tenantId, open.id, effective],
            );
          await this.openPrice(id, input.basePrice, effective, actorId);
        }
      }
      return (await this.service(id, effective)) as Service;
    });
  }

  // ---------- resource ----------
  listResources(filter: ListFilter) {
    const params: unknown[] = [this.tenantId];
    let sql = 'SELECT * FROM resource WHERE tenant_id = $1';
    if (filter.branchId) sql += ` AND branch_id = $${params.push(filter.branchId)}`;
    if (filter.q) sql += ` AND name ILIKE $${params.push(like(filter.q))}`;
    return this.page(sql, params, filter, resourceDto);
  }
  async resource(id: string, lock = false) {
    const [row] = await this.manager.query(
      `SELECT * FROM resource WHERE tenant_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`,
      [this.tenantId, id],
    );
    return row ? resourceDto(row) : null;
  }
  insertResource(input: { branchId: string; typeId: string; name: string }) {
    return guarded(async () => {
      const [row] = await this.manager.query(
        `INSERT INTO resource (tenant_id, branch_id, type_id, name) VALUES ($1, $2, $3, $4) RETURNING *`,
        [this.tenantId, input.branchId, input.typeId, input.name],
      );
      return resourceDto(row);
    });
  }
  updateResource(
    id: string,
    input: {
      branchId?: string;
      typeId?: string;
      name?: string;
      isActive?: boolean;
      status?: ResourceStatus;
    },
  ) {
    return guarded(async () => {
      const [rows] = await this.manager.query(
        `UPDATE resource SET branch_id = COALESCE($3, branch_id), type_id = COALESCE($4, type_id),
           name = COALESCE($5, name), is_active = COALESCE($6, is_active),
           status = COALESCE($7, status), updated_at = now(), version = version + 1
         WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        [
          this.tenantId,
          id,
          input.branchId ?? null,
          input.typeId ?? null,
          input.name ?? null,
          input.isActive ?? null,
          input.status ?? null,
        ],
      );
      return rows[0] ? resourceDto(rows[0]) : fail(404, 'NOT_FOUND', 'Không tìm thấy tài nguyên');
    });
  }

  // ---------- requirements ----------
  async requirements(serviceId: string): Promise<Requirement[]> {
    const rows: Row[] = await this.manager.query(
      `SELECT resource_type_id, quantity FROM service_resource_requirement
       WHERE tenant_id = $1 AND service_id = $2 ORDER BY resource_type_id`,
      [this.tenantId, serviceId],
    );
    return rows.map((row) => ({
      resourceTypeId: row.resource_type_id as string,
      quantity: row.quantity as number,
    }));
  }
  replaceRequirements(serviceId: string, items: Requirement[]) {
    return guarded(async () => {
      await this.manager.query(
        'DELETE FROM service_resource_requirement WHERE tenant_id = $1 AND service_id = $2',
        [this.tenantId, serviceId],
      );
      for (const item of items)
        await this.manager.query(
          `INSERT INTO service_resource_requirement (tenant_id, service_id, resource_type_id, quantity)
           VALUES ($1, $2, $3, $4)`,
          [this.tenantId, serviceId, item.resourceTypeId, item.quantity],
        );
      return this.requirements(serviceId);
    });
  }

  // ---------- planning day (T-M2-D3) ----------
  async lockPlanningDay(branchId: string, date: string) {
    await this.manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [
      `catalog-planning:${this.tenantId}:${branchId}:${date}`,
    ]);
  }
  async planningDay(branchId: string, date: string) {
    const [row] = await this.manager.query(
      `SELECT branch_id, to_char(local_date, 'YYYY-MM-DD') AS date, revision, snapshot, published_at
       FROM catalog_planning_day WHERE tenant_id = $1 AND branch_id = $2 AND local_date = $3`,
      [this.tenantId, branchId, date],
    );
    return row ? { day: dayDto(row), snapshot: row.snapshot as CatalogPlanning } : null;
  }
  buildSnapshot(branchId: string, date: string, revision: number, priceAt: Date) {
    return buildSnapshotFromDatabase(this.manager, {
      tenantId: this.tenantId,
      branchId,
      date,
      revision,
      priceAt,
    });
  }
  async insertPlanningDay(snapshot: CatalogPlanning): Promise<PublishedDay> {
    try {
      const [row] = await this.manager.query(
        `INSERT INTO catalog_planning_day (tenant_id, branch_id, local_date, revision, snapshot)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         RETURNING branch_id, to_char(local_date, 'YYYY-MM-DD') AS date, revision, published_at`,
        [
          this.tenantId,
          snapshot.branchId,
          snapshot.date,
          snapshot.revision,
          JSON.stringify(snapshot),
        ],
      );
      return dayDto(row);
    } catch (error) {
      const code =
        error instanceof QueryFailedError ? (error.driverError as { code?: string }).code : null;
      if (code === '23505')
        fail(409, 'PLANNING_DAY_PUBLISHED', 'Ngày này đã được công bố, không thể sửa');
      throw error;
    }
  }
  listPlanningDays(branchId: string, from: string, to: string, page: PageQuery) {
    return this.page(
      `SELECT branch_id, local_date, to_char(local_date, 'YYYY-MM-DD') AS date, revision,
         published_at, created_at, id
       FROM catalog_planning_day
       WHERE tenant_id = $1 AND branch_id = $2 AND local_date BETWEEN $3 AND $4`,
      [this.tenantId, branchId, from, to],
      page,
      dayDto,
      'created_at, id',
    );
  }
}

export class TypeormCatalogStore implements CatalogStore {
  constructor(private readonly source: DataSource) {}

  run<T>(
    context: { tenantId: string; userId: string | null },
    work: (tx: CatalogTx) => Promise<T>,
    options: { readOnly?: boolean; isolation?: 'REPEATABLE READ' } = {},
  ): Promise<T> {
    const body = async (manager: EntityManager) => {
      if (options.readOnly) await manager.query('SET TRANSACTION READ ONLY');
      // SET LOCAL qua tham số: context chỉ sống trong transaction này (không rò qua pool).
      await manager.query(
        `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`,
        [context.tenantId, context.userId ?? ''],
      );
      return work(new CatalogTransaction(manager, context.tenantId, context.userId));
    };
    if (!options.isolation) return this.source.transaction(body);
    const isolation = options.isolation;
    // REPEATABLE READ fixes its snapshot at the first statement; a concurrent commit (same
    // idempotency key, serialization) surfaces as 23505/40001. Retry once: the new snapshot
    // sees the committed row and replays/409s through the normal path.
    return this.source.transaction(isolation, body).catch((error: unknown) => {
      const code =
        error instanceof QueryFailedError ? (error.driverError as { code?: string }).code : null;
      if (code === '23505' || code === '40001') return this.source.transaction(isolation, body);
      throw error;
    });
  }
}
