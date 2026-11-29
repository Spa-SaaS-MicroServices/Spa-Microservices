// One-time CR-001 contract source update; generated TS is produced by generate-types.mjs.
import { readFileSync, writeFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const str = (maxLength = 500) => ({ type: 'string', maxLength });
const uuid = { type: 'string', format: 'uuid' };
const date = { type: 'string', format: 'date-time' };
const int = (minimum = 0, maximum = 2147483647) => ({ type: 'integer', minimum, maximum });
const bool = { type: 'boolean' };
const obj = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  additionalProperties: false,
  required,
  properties,
});
const nullable = (schema) => ({ ...schema, nullable: true });
const file = 'docs/contracts/identity-service.openapi.yaml';
const doc = parse(readFileSync(file, 'utf8'));
const s = doc.components.schemas;
s.PlanInput = obj({
  name: str(120),
  description: str(2000),
  price: int(0, 999999999),
  periodDays: int(1, 366),
  maxBranches: int(1, 10000),
  maxStaff: int(1, 100000),
  isActive: bool,
});
s.Plan = obj({ ...s.PlanInput.properties, id: uuid, createdAt: date, updatedAt: date });
s.LegalInput = obj({
  legalName: str(200),
  taxCode: { type: 'string', pattern: '^(\\d{10}|\\d{13})$' },
  address: str(),
  representativeName: str(120),
  representativeTitle: str(120),
  representativePhone: { type: 'string', pattern: '^0\\d{9,10}$' },
  planId: uuid,
});
s.TenantApplication = obj({
  ...s.LegalInput.properties,
  name: str(120),
  subdomain: { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$' },
  email: { type: 'string', format: 'email', maxLength: 254 },
  password: { type: 'string', minLength: 8, maxLength: 128, writeOnly: true },
});
s.LegalProfile = obj({
  ...s.LegalInput.properties,
  documentType: { type: 'string', enum: ['image/jpeg', 'image/png', 'application/pdf'] },
  documentSize: int(1, 10485760),
  verifiedAt: nullable(date),
  verifiedBy: nullable(uuid),
});
s.Subscription = obj({
  id: uuid,
  tenantId: uuid,
  planId: uuid,
  planName: str(120),
  price: int(0, 999999999),
  periodDays: int(1, 366),
  maxBranches: int(1, 10000),
  maxStaff: int(1, 100000),
  startAt: date,
  endAt: date,
  activatedAt: date,
  activatedBy: uuid,
});
s.AdminTenant = obj({
  ...s.Tenant.properties,
  createdAt: date,
  updatedAt: date,
  ownerCount: int(),
  legal: nullable(ref('LegalProfile')),
  subscription: nullable(ref('Subscription')),
  suspensionReason: { type: 'string', enum: ['ADMIN', 'EXPIRED', null], nullable: true },
  reviewPending: bool,
});
s.AdminOwner = obj({
  id: uuid,
  email: { type: 'string', format: 'email' },
  tenantId: uuid,
  tenantName: str(120),
  isActive: bool,
  createdAt: date,
});
s.StaffAccount = obj({
  ...s.AdminOwner.properties,
  role: { type: 'string', enum: ['BRANCH_MANAGER', 'RECEPTIONIST', 'STAFF'] },
  branchId: uuid,
});
s.AdminAudit = obj({
  id: uuid,
  createdAt: date,
  actorId: uuid,
  actorEmail: nullable({ type: 'string' }),
  tenantId: nullable(uuid),
  action: str(80),
  entityType: str(80),
  entityId: uuid,
  reason: nullable(str()),
  before: nullable({ type: 'object', additionalProperties: true }),
  after: nullable({ type: 'object', additionalProperties: true }),
  requestId: uuid,
});
s.AdminOverview = obj(
  Object.fromEntries(
    [
      'tenants',
      'pendingTenants',
      'activeTenants',
      'suspendedTenants',
      'owners',
      'disabledOwners',
      'activePlans',
      'pendingReviews',
    ].map((k) => [k, int()]),
  ),
);
s.Entitlements = obj({
  maxBranches: nullable(int(1, 10000)),
  maxStaff: nullable(int(1, 100000)),
  endAt: nullable(date),
});
for (const schema of Object.values(s))
  if (schema.properties?.tenant && schema.properties?.user && schema !== s.AdminTenant)
    schema.properties.entitlements = ref('Entitlements');
const reason = { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' };
s.AdminReason = obj({ reason });
s.TenantAction = obj({
  action: { type: 'string', enum: ['approve', 'reject', 'suspend', 'resume'] },
  reason,
  verified: bool,
});
s.Renewal = obj({ planId: uuid, reason });
s.AdminActive = obj({ isActive: bool, reason });
s.PlanMutation = obj({ ...s.PlanInput.properties, reason });
s.OwnerMutation = obj({
  tenantId: uuid,
  email: { type: 'string', format: 'email', maxLength: 254 },
  password: { type: 'string', minLength: 8, maxLength: 128, writeOnly: true },
  reason,
});
s.StaffMutation = obj({
  email: { type: 'string', format: 'email', maxLength: 254 },
  password: { type: 'string', minLength: 8, maxLength: 128, writeOnly: true },
  role: s.StaffAccount.properties.role,
  branchId: uuid,
});
s.Revoked = obj({ revoked: bool });
for (const name of ['Plan', 'AdminTenant', 'AdminOwner', 'AdminAudit', 'StaffAccount'])
  s[`${name}Page`] = obj({
    items: { type: 'array', items: ref(name) },
    page: int(1),
    pageSize: int(1, 100),
    total: int(),
  });
function operation(
  path,
  method,
  id,
  result,
  roles,
  body,
  filters = [],
  status = '200',
  multipart = false,
) {
  const parameters = [];
  if (path.includes('{id}'))
    parameters.push({ name: 'id', in: 'path', required: true, schema: uuid });
  if (method !== 'get')
    parameters.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: true,
      schema: { type: 'string', minLength: 8, maxLength: 128 },
    });
  for (const name of filters)
    parameters.push({
      name,
      in: 'query',
      schema: name === 'page' ? int(1) : name === 'pageSize' ? int(1, 100) : str(120),
    });
  const response =
    result === 'binary'
      ? {
          description: 'Tài liệu riêng tư, không cache',
          content: Object.fromEntries(
            ['image/jpeg', 'image/png', 'application/pdf'].map((t) => [
              t,
              { schema: { type: 'string', format: 'binary' } },
            ]),
          ),
        }
      : { description: 'Thành công', content: { 'application/json': { schema: ref(result) } } };
  const responses = { [status]: response };
  for (const code of ['400', '401', '403', '404', '409', '413', '503'])
    responses[code] = {
      description: 'Xem CR-001: validation, quyền, trạng thái, hạn mức hoặc phụ thuộc',
      content: { 'application/json': { schema: ref('Error') } },
    };
  const op = {
    operationId: id,
    summary: id,
    description:
      'CR-001 / ADR15. Không có bước thanh toán. Phân quyền và tenant scope được kiểm tra tại service.',
    'x-roles': roles,
    'x-priority': 'P1',
    parameters,
    responses,
  };
  if (roles.includes('PUBLIC')) op.security = [];
  if (body)
    op.requestBody = {
      required: true,
      content: multipart
        ? {
            'multipart/form-data': {
              schema: obj({
                application: { type: 'string', description: `JSON theo schema ${body}` },
                document: {
                  type: 'string',
                  format: 'binary',
                  description: 'JPEG/PNG/PDF, tối đa 10 MiB',
                },
              }),
            },
          }
        : { 'application/json': { schema: ref(body) } },
    };
  (doc.paths[path] ??= {})[method] = op;
}
const SA = ['SUPER_ADMIN'],
  TO = ['TENANT_OWNER'],
  TM = ['TENANT_OWNER', 'BRANCH_MANAGER'],
  P = ['page', 'pageSize'];
operation('/public/plans', 'get', 'publicPlatformPlans', 'PlanPage', ['PUBLIC'], null, P);
operation(
  '/tenant-applications',
  'post',
  'submitTenantApplication',
  'AdminTenant',
  ['PUBLIC'],
  'TenantApplication',
  [],
  '201',
  true,
);
operation('/tenant/me', 'get', 'myTenantApplication', 'AdminTenant', TO);
operation(
  '/tenant/me/application',
  'put',
  'resubmitTenantApplication',
  'AdminTenant',
  TO,
  'LegalInput',
  [],
  '200',
  true,
);
operation('/tenant/me/legal-document', 'get', 'myLegalDocument', 'binary', TO);
operation('/tenant/me/history', 'get', 'myTenantHistory', 'AdminAuditPage', TO, null, [
  ...P,
  'action',
]);
operation('/admin/overview', 'get', 'platformOverview', 'AdminOverview', SA);
operation('/admin/tenants', 'get', 'adminTenants', 'AdminTenantPage', SA, null, [
  ...P,
  'q',
  'status',
]);
operation('/admin/tenants/{id}', 'get', 'adminTenant', 'AdminTenant', SA);
operation('/admin/tenants/{id}/legal-document', 'get', 'adminLegalDocument', 'binary', SA);
operation(
  '/admin/tenants/{id}/actions',
  'post',
  'adminTenantAction',
  'AdminTenant',
  SA,
  'TenantAction',
);
operation(
  '/admin/tenants/{id}/renewals',
  'post',
  'adminRenewTenant',
  'Subscription',
  SA,
  'Renewal',
);
operation('/admin/owners', 'get', 'adminOwners', 'AdminOwnerPage', SA, null, [
  ...P,
  'q',
  'tenantId',
  'isActive',
]);
operation(
  '/admin/owners',
  'post',
  'adminCreateOwner',
  'AdminOwner',
  SA,
  'OwnerMutation',
  [],
  '201',
);
operation(
  '/admin/owners/{id}/active',
  'patch',
  'adminOwnerActive',
  'AdminOwner',
  SA,
  'AdminActive',
);
operation(
  '/admin/owners/{id}/sessions',
  'post',
  'adminRevokeOwnerSessions',
  'Revoked',
  SA,
  'AdminReason',
);
operation('/admin/plans', 'get', 'adminPlans', 'PlanPage', SA, null, [...P, 'q', 'isActive']);
operation('/admin/plans', 'post', 'adminCreatePlan', 'Plan', SA, 'PlanMutation', [], '201');
operation('/admin/plans/{id}', 'put', 'adminUpdatePlan', 'Plan', SA, 'PlanMutation');
operation('/admin/audit', 'get', 'adminAudit', 'AdminAuditPage', SA, null, [
  ...P,
  'tenantId',
  'entityId',
  'action',
]);
operation('/tenant/staff-accounts', 'get', 'tenantStaffAccounts', 'StaffAccountPage', TM, null, [
  ...P,
  'q',
]);
operation(
  '/tenant/staff-accounts',
  'post',
  'tenantCreateStaffAccount',
  'StaffAccount',
  TM,
  'StaffMutation',
  [],
  '201',
);
operation(
  '/tenant/staff-accounts/{id}/active',
  'patch',
  'tenantStaffActive',
  'StaffAccount',
  TM,
  'AdminActive',
);
doc.info.version = '1.1.0';
doc['x-approved-extension'] = 'CR-001';
writeFileSync(file, stringify(doc, { lineWidth: 100 }));
const cf = 'docs/contracts/catalog-service.openapi.yaml';
const c = parse(readFileSync(cf, 'utf8'));
c.info.version = '1.1.0';
c['x-approved-extension'] = 'CR-001';
c.paths['/internal/tenants/{tenantId}/usage'] = {
  get: {
    operationId: 'internalTenantUsage',
    summary: 'Số chi nhánh đang hoạt động',
    description:
      'CR-001. Bắt buộc cả JWT thật và X-Internal-Token. SA hoặc chủ đúng tenant. Gateway chặn /internal.',
    'x-roles': ['SUPER_ADMIN', 'TENANT_OWNER'],
    'x-priority': 'P1',
    parameters: [
      { name: 'tenantId', in: 'path', required: true, schema: uuid },
      { name: 'X-Internal-Token', in: 'header', required: true, schema: str(512) },
    ],
    responses: {
      200: {
        description: 'Thành công',
        content: { 'application/json': { schema: obj({ activeBranches: int() }) } },
      },
      401: { description: 'UNAUTHENTICATED' },
      403: { description: 'FORBIDDEN' },
      503: { description: 'DEPENDENCY_UNAVAILABLE' },
    },
  },
};
writeFileSync(cf, stringify(c, { lineWidth: 100 }));
const nf = 'docs/contracts/notification-service.openapi.yaml';
const n = parse(readFileSync(nf, 'utf8'));
n.info.version = '1.1.0';
n['x-approved-extension'] = 'CR-001';
n.components.schemas.PlatformEmail = obj({
  id: uuid,
  tenantId: uuid,
  kind: str(40),
  recipient: { type: 'string', format: 'email' },
  subject: str(200),
  status: { type: 'string', enum: ['QUEUED', 'SENDING', 'SENT', 'FAILED'] },
  attempts: int(),
  lastError: nullable(str(80)),
  createdAt: date,
});
n.components.schemas.PlatformEmailPage = obj({
  items: { type: 'array', items: ref('PlatformEmail') },
  page: int(1),
  pageSize: int(1, 100),
  total: int(),
});
n.paths['/platform-notices'] = {
  get: {
    operationId: 'platformNoticeLogs',
    summary: 'Nhật ký thông báo duyệt và kỳ hạn tenant',
    description:
      'CR-001. SA xem toàn nền tảng; chủ spa chỉ xem tenant của mình. LOG_MODE chỉ là mô phỏng, SENT SMTP nghĩa là máy chủ nhận gửi; UNKNOWN không tự gửi lại.',
    'x-roles': ['SUPER_ADMIN', 'TENANT_OWNER'],
    'x-priority': 'P1',
    parameters: P.map((name) => ({
      name,
      in: 'query',
      schema: name === 'pageSize' ? int(1, 100) : int(1),
    })),
    responses: {
      200: {
        description: 'Thành công',
        content: { 'application/json': { schema: ref('PlatformEmailPage') } },
      },
      400: { description: 'VALIDATION_ERROR' },
      401: { description: 'UNAUTHENTICATED' },
      403: { description: 'FORBIDDEN' },
      503: { description: 'DEPENDENCY_UNAVAILABLE' },
    },
  },
};
writeFileSync(nf, stringify(n, { lineWidth: 100 }));
writeFileSync(
  'docs/contracts/platform-notice.schema.json',
  JSON.stringify(
    {
      $schema: 'http://json-schema.org/draft-07/schema#',
      title: 'platform.notice-requested.v1',
      ...obj({
        eventId: uuid,
        type: { const: 'platform.notice-requested.v1' },
        schemaVersion: { const: 1 },
        producer: { const: 'identity-service' },
        tenantId: uuid,
        aggregateId: uuid,
        occurredAt: date,
        payload: obj({
          recipient: { type: 'string', format: 'email', maxLength: 254 },
          subject: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[^\\r\\n]+$' },
          message: { type: 'string', minLength: 1, maxLength: 5000 },
          kind: { type: 'string', minLength: 1, maxLength: 40 },
        }),
      }),
    },
    null,
    2,
  ) + '\n',
);
