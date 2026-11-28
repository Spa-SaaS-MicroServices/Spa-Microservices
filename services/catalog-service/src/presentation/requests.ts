import type { ListFilter, PageQuery } from '../application/ports';
import {
  fail,
  type BranchConfig,
  type FieldError,
  type Requirement,
  type ResourceStatus,
  type ServiceConfig,
} from '../domain/catalog';

/**
 * Transport validation theo OpenAPI (additionalProperties=false, PUT đầy đủ). Kiểu/required ở
 * đây; quy tắc nghiệp vụ (độ dài, khoảng giá, giờ…) ở domain normalize*.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Json = Record<string, unknown>;

export function invalid(details: FieldError[]): never {
  return fail(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', details);
}
function object(body: unknown, allowed: string[], required: string[]): Json {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    invalid([{ field: 'body', message: 'Phải là đối tượng JSON' }]);
  const errors: FieldError[] = [];
  for (const key of Object.keys(body as Json))
    if (!allowed.includes(key)) errors.push({ field: key, message: 'Trường không được hỗ trợ' });
  for (const key of required)
    if ((body as Json)[key] === undefined) errors.push({ field: key, message: 'Bắt buộc nhập' });
  if (errors.length) invalid(errors);
  return body as Json;
}
function expect(errors: FieldError[], ok: boolean, field: string, message: string) {
  if (!ok) errors.push({ field, message });
}
const isNumber = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const optional = (v: unknown, test: (v: unknown) => boolean) =>
  v === undefined || v === null || test(v);

export function uuid(value: string | undefined, field: string): string {
  if (!value || !UUID.test(value)) invalid([{ field, message: 'Phải là UUID hợp lệ' }]);
  return value.toLowerCase();
}
export function idempotencyKey(value: string | undefined): string {
  if (!value || value.length < 8 || value.length > 128)
    invalid([{ field: 'Idempotency-Key', message: 'Bắt buộc, dài 8 đến 128 ký tự' }]);
  return value;
}

function positive(value: unknown, field: string, fallback: number, max?: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d{0,8}$/.test(value) || (max && Number(value) > max))
    invalid([
      { field, message: max ? `Phải là số nguyên từ 1 đến ${max}` : 'Phải là số nguyên dương' },
    ]);
  return Number(value);
}
/** Chỉ tham số có trong spec; tham số lạ hoặc lặp bị từ chối. */
export function queryKeys(query: Json, allowed: string[]) {
  const errors: FieldError[] = [];
  for (const [key, value] of Object.entries(query))
    if (!allowed.includes(key) || typeof value !== 'string')
      errors.push({ field: key, message: 'Tham số truy vấn không hợp lệ' });
  if (errors.length) invalid(errors);
}
export function pageQuery(query: Json): PageQuery {
  return {
    page: positive(query.page, 'page', 1),
    pageSize: positive(query.pageSize, 'pageSize', 20, 100),
  };
}
export function listFilter(query: Json): ListFilter {
  queryKeys(query, ['page', 'pageSize', 'branchId', 'q']);
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  if (q.length > 120) invalid([{ field: 'q', message: 'Tối đa 120 ký tự' }]);
  return {
    ...pageQuery(query),
    branchId: query.branchId === undefined ? undefined : uuid(query.branchId as string, 'branchId'),
    q: q || undefined,
  };
}

export function branchInput(body: unknown): BranchConfig {
  const b = object(
    body,
    ['name', 'address', 'lat', 'lng', 'openingHours', 'holidays'],
    ['name', 'address', 'openingHours', 'holidays'],
  );
  const errors: FieldError[] = [];
  expect(errors, typeof b.name === 'string', 'name', 'Phải là chuỗi');
  expect(errors, typeof b.address === 'string', 'address', 'Phải là chuỗi');
  expect(errors, b.lat === undefined || isNumber(b.lat), 'lat', 'Phải là số');
  expect(errors, b.lng === undefined || isNumber(b.lng), 'lng', 'Phải là số');
  expect(errors, Array.isArray(b.openingHours), 'openingHours', 'Phải là danh sách');
  expect(errors, Array.isArray(b.holidays), 'holidays', 'Phải là danh sách');
  if (Array.isArray(b.openingHours))
    b.openingHours.forEach((w, i) => {
      if (typeof w !== 'object' || w === null || Array.isArray(w))
        return errors.push({ field: `openingHours[${i}]`, message: 'Khung giờ không hợp lệ' });
      for (const key of Object.keys(w))
        if (!['dayOfWeek', 'open', 'close'].includes(key))
          errors.push({ field: `openingHours[${i}].${key}`, message: 'Trường không được hỗ trợ' });
      return 0;
    });
  if (errors.length) invalid(errors);
  return {
    name: b.name as string,
    address: b.address as string,
    lat: (b.lat as number | undefined) ?? null,
    lng: (b.lng as number | undefined) ?? null,
    openingHours: b.openingHours as BranchConfig['openingHours'],
    holidays: b.holidays as string[],
  };
}

export function namedInput(body: unknown): string {
  const b = object(body, ['name'], ['name']);
  if (typeof b.name !== 'string') invalid([{ field: 'name', message: 'Phải là chuỗi' }]);
  return b.name;
}

export function serviceInput(body: unknown): ServiceConfig {
  const b = object(
    body,
    [
      'categoryId',
      'name',
      'description',
      'durationMinutes',
      'basePrice',
      'commissionRate',
      'imageUrl',
    ],
    ['name', 'durationMinutes', 'basePrice'],
  );
  const errors: FieldError[] = [];
  expect(
    errors,
    optional(b.categoryId, (v) => typeof v === 'string' && UUID.test(v)),
    'categoryId',
    'Phải là UUID hoặc null',
  );
  expect(errors, typeof b.name === 'string', 'name', 'Phải là chuỗi');
  expect(
    errors,
    optional(b.description, (v) => typeof v === 'string'),
    'description',
    'Phải là chuỗi hoặc null',
  );
  expect(errors, Number.isInteger(b.durationMinutes), 'durationMinutes', 'Phải là số nguyên');
  expect(errors, Number.isInteger(b.basePrice), 'basePrice', 'Phải là số nguyên VNĐ');
  expect(errors, optional(b.commissionRate, isNumber), 'commissionRate', 'Phải là số hoặc null');
  expect(
    errors,
    optional(b.imageUrl, (v) => typeof v === 'string'),
    'imageUrl',
    'Phải là chuỗi hoặc null',
  );
  if (errors.length) invalid(errors);
  return {
    categoryId: ((b.categoryId as string | null | undefined) ?? null)?.toLowerCase() ?? null,
    name: b.name as string,
    description: (b.description as string | null | undefined) ?? null,
    durationMinutes: b.durationMinutes as number,
    basePrice: b.basePrice as number,
    commissionRate: (b.commissionRate as number | null | undefined) ?? null,
    imageUrl: (b.imageUrl as string | null | undefined) ?? null,
  };
}

export function resourceInput(body: unknown) {
  const b = object(body, ['branchId', 'typeId', 'name'], ['branchId', 'typeId', 'name']);
  if (typeof b.name !== 'string') invalid([{ field: 'name', message: 'Phải là chuỗi' }]);
  return {
    branchId: uuid(b.branchId as string, 'branchId'),
    typeId: uuid(b.typeId as string, 'typeId'),
    name: b.name,
  };
}

export function requirementsInput(body: unknown): Requirement[] {
  const b = object(body, ['items'], ['items']);
  if (!Array.isArray(b.items)) invalid([{ field: 'items', message: 'Phải là danh sách' }]);
  const errors: FieldError[] = [];
  (b.items as unknown[]).forEach((item, i) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item))
      return errors.push({ field: `items[${i}]`, message: 'Phần tử không hợp lệ' });
    for (const key of Object.keys(item))
      if (!['resourceTypeId', 'quantity'].includes(key))
        errors.push({ field: `items[${i}].${key}`, message: 'Trường không được hỗ trợ' });
    return 0;
  });
  if (errors.length) invalid(errors);
  return b.items as Requirement[];
}

export function activeInput(body: unknown): boolean {
  const b = object(body, ['isActive'], ['isActive']);
  if (typeof b.isActive !== 'boolean')
    invalid([{ field: 'isActive', message: 'Phải là true/false' }]);
  return b.isActive;
}

export function statusInput(body: unknown): ResourceStatus {
  const b = object(body, ['status'], ['status']);
  if (b.status !== 'AVAILABLE' && b.status !== 'MAINTENANCE')
    invalid([{ field: 'status', message: 'Phải là AVAILABLE hoặc MAINTENANCE' }]);
  return b.status;
}
