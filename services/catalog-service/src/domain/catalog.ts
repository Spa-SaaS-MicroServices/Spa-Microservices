/**
 * Pure catalog domain (no NestJS/TypeORM). Rules: baseline BR04/BR05/BR06,
 * FR-BRANCH-01/03, FR-RES-01/02/06, FR-SVC-01. Business date is Asia/Ho_Chi_Minh.
 */
export const resourceStatuses = ['AVAILABLE', 'MAINTENANCE'] as const;
export type ResourceStatus = (typeof resourceStatuses)[number];

export interface OpeningWindow {
  dayOfWeek: number; // 0 = Chủ nhật … 6 = Thứ bảy (theo ngày VN)
  open: string; // HH:mm
  close: string; // HH:mm
}
export interface BranchConfig {
  name: string;
  address: string;
  lat: number | null;
  lng: number | null;
  openingHours: OpeningWindow[];
  holidays: string[];
}
export interface Branch extends BranchConfig {
  id: string;
  tenantId: string;
  isActive: boolean;
}
export interface ServiceConfig {
  categoryId: string | null;
  name: string;
  description: string | null;
  durationMinutes: number;
  basePrice: number;
  commissionRate: number | null;
  imageUrl: string | null;
}
export interface Requirement {
  resourceTypeId: string;
  quantity: number;
}
export interface Resource {
  id: string;
  tenantId: string;
  branchId: string;
  typeId: string;
  name: string;
  status: ResourceStatus;
  isActive: boolean;
}
export interface PlanningService {
  id: string;
  name: string;
  durationMinutes: number;
  unitPrice: number;
  commissionRate: number | null;
  requirements: Requirement[];
}
/** Immutable snapshot, shape = OpenAPI CatalogPlanning. */
export interface CatalogPlanning {
  tenantId: string;
  branchId: string;
  date: string;
  revision: number;
  openAt: string | null;
  closeAt: string | null;
  services: PlanningService[];
  resources: Resource[];
}

export interface FieldError {
  field: string;
  message: string;
}
export class CatalogError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: FieldError[],
  ) {
    super(message);
  }
}
export function fail(status: number, code: string, message: string, details?: FieldError[]): never {
  throw new CatalogError(status, code, message, details);
}

export const BUSINESS_TIME_ZONE = 'Asia/Ho_Chi_Minh';
// Việt Nam không dùng DST: offset cố định +07:00, không phụ thuộc timezone máy.
const VN_OFFSET_MINUTES = 7 * 60;
const MAX_PRICE = 999_999_999;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isLocalDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const [y, m, d] = match.slice(1).map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}
export function vietnamToday(now: Date = new Date()): string {
  return new Date(now.getTime() + VN_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
export function dayOfWeek(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** Local VN date + HH:mm → UTC ISO string có Z. */
export function vietnamTimeToUtc(date: string, time: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d, 0, minutes(time) - VN_OFFSET_MINUTES);
  return new Date(utc).toISOString().replace('.000Z', 'Z');
}

function text(
  errors: FieldError[],
  field: string,
  value: unknown,
  max: number,
  required = true,
): string | null {
  if (value === null || value === undefined) {
    if (required) errors.push({ field, message: 'Bắt buộc nhập' });
    return null;
  }
  if (typeof value !== 'string') {
    errors.push({ field, message: 'Phải là chuỗi ký tự' });
    return null;
  }
  const trimmed = value.trim();
  if ((required && trimmed.length < 1) || trimmed.length > max)
    errors.push({ field, message: `Độ dài phải từ ${required ? 1 : 0} đến ${max} ký tự` });
  return trimmed;
}
function invalid(errors: FieldError[]): void {
  if (errors.length) fail(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', errors);
}

export function normalizeName(value: unknown): string {
  const errors: FieldError[] = [];
  const name = text(errors, 'name', value, 120);
  invalid(errors);
  return name as string;
}

/** BR04: giờ từng thứ không lặp, open<close cùng ngày; ngày nghỉ là ngày có thật, không trùng. */
export function normalizeBranch(input: BranchConfig): BranchConfig {
  const errors: FieldError[] = [];
  const name = text(errors, 'name', input.name, 120);
  const address = text(errors, 'address', input.address, 255);
  const coordinate = (field: 'lat' | 'lng', limit: number) => {
    const value = input[field];
    if (value === null || value === undefined) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit)
      errors.push({ field, message: `Phải nằm trong khoảng -${limit}..${limit}` });
    return value;
  };
  const lat = coordinate('lat', 90);
  const lng = coordinate('lng', 180);
  const seenDays = new Set<number>();
  const openingHours = (Array.isArray(input.openingHours) ? input.openingHours : []).map(
    (window: unknown, i) => {
      const field = `openingHours[${i}]`;
      if (!isObject(window)) {
        errors.push({ field, message: 'Khung giờ không hợp lệ' });
        return null;
      }
      const day = window.dayOfWeek as number;
      if (!Number.isInteger(day) || day < 0 || day > 6)
        errors.push({ field: `${field}.dayOfWeek`, message: 'Thứ phải từ 0 đến 6' });
      else if (seenDays.has(day))
        errors.push({ field: `${field}.dayOfWeek`, message: 'Mỗi thứ chỉ có một khung giờ' });
      seenDays.add(day);
      if (
        typeof window.open !== 'string' ||
        typeof window.close !== 'string' ||
        !TIME.test(window.open) ||
        !TIME.test(window.close)
      )
        errors.push({ field, message: 'Giờ phải theo định dạng HH:mm' });
      else if (minutes(window.open) >= minutes(window.close))
        errors.push({ field, message: 'Giờ mở cửa phải trước giờ đóng cửa' });
      return { dayOfWeek: day, open: window.open as string, close: window.close as string };
    },
  );
  if (!Array.isArray(input.openingHours) || input.openingHours.length > 7)
    errors.push({ field: 'openingHours', message: 'Tối đa 7 khung giờ' });
  const seenHolidays = new Set<string>();
  for (const [i, holiday] of (Array.isArray(input.holidays) ? input.holidays : []).entries()) {
    if (typeof holiday !== 'string' || !isLocalDate(holiday))
      errors.push({ field: `holidays[${i}]`, message: 'Ngày không tồn tại' });
    else if (seenHolidays.has(holiday))
      errors.push({ field: `holidays[${i}]`, message: 'Ngày nghỉ bị trùng' });
    else seenHolidays.add(holiday);
  }
  if (!Array.isArray(input.holidays))
    errors.push({ field: 'holidays', message: 'Phải là danh sách ngày' });
  invalid(errors);
  return {
    name: name as string,
    address: address as string,
    lat,
    lng,
    openingHours: (openingHours as OpeningWindow[]).sort((a, b) => a.dayOfWeek - b.dayOfWeek),
    holidays: [...seenHolidays].sort(),
  };
}

/** BR05: tên 1–120, 1–600 phút, giá nguyên 0..999999999, rate 0..1 tối đa 4 chữ số thập phân. */
export function normalizeService(input: ServiceConfig): ServiceConfig {
  const errors: FieldError[] = [];
  const name = text(errors, 'name', input.name, 120);
  const description = text(errors, 'description', input.description, 2000, false);
  if (
    !Number.isInteger(input.durationMinutes) ||
    input.durationMinutes < 1 ||
    input.durationMinutes > 600
  )
    errors.push({ field: 'durationMinutes', message: 'Thời lượng phải từ 1 đến 600 phút' });
  if (!Number.isInteger(input.basePrice) || input.basePrice < 0 || input.basePrice > MAX_PRICE)
    errors.push({ field: 'basePrice', message: 'Giá phải là số nguyên VNĐ từ 0 đến 999.999.999' });
  const rate = input.commissionRate ?? null;
  if (rate !== null && !isRate(rate))
    errors.push({
      field: 'commissionRate',
      message: 'Tỷ lệ từ 0 đến 1, tối đa 4 chữ số thập phân',
    });
  const imageUrl = input.imageUrl ?? null;
  if (imageUrl !== null && !isHttpUrl(imageUrl))
    errors.push({ field: 'imageUrl', message: 'Đường dẫn ảnh không hợp lệ' });
  invalid(errors);
  return {
    categoryId: input.categoryId ?? null,
    name: name as string,
    description: description ? description : null,
    durationMinutes: input.durationMinutes,
    basePrice: input.basePrice,
    commissionRate: rate,
    imageUrl,
  };
}
export function isRate(value: number): boolean {
  return (
    typeof value === 'number' &&
    value >= 0 &&
    value <= 1 &&
    Math.abs(Math.round(value * 10_000) - value * 10_000) < 1e-6
  );
}
function isHttpUrl(value: string): boolean {
  if (typeof value !== 'string' || value.length > 255) return false;
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** FR-RES-02: mỗi loại tài nguyên một dòng, số lượng 1..20. */
export function normalizeRequirements(items: Requirement[]): Requirement[] {
  if (!Array.isArray(items))
    fail(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [
      { field: 'items', message: 'Phải là danh sách' },
    ]);
  const errors: FieldError[] = [];
  const seen = new Set<string>();
  for (const [i, item] of (items as unknown[]).entries()) {
    if (!isObject(item)) {
      errors.push({ field: `items[${i}]`, message: 'Phần tử không hợp lệ' });
      continue;
    }
    const { resourceTypeId, quantity } = item;
    if (typeof resourceTypeId !== 'string' || !UUID.test(resourceTypeId))
      errors.push({
        field: `items[${i}].resourceTypeId`,
        message: 'Mã loại tài nguyên không hợp lệ',
      });
    else if (seen.has(resourceTypeId.toLowerCase()))
      errors.push({ field: `items[${i}].resourceTypeId`, message: 'Loại tài nguyên bị trùng' });
    else seen.add(resourceTypeId.toLowerCase());
    if (!Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > 20)
      errors.push({ field: `items[${i}].quantity`, message: 'Số lượng phải từ 1 đến 20' });
  }
  invalid(errors);
  return items
    .map(({ resourceTypeId, quantity }) => ({
      resourceTypeId: resourceTypeId.toLowerCase(),
      quantity,
    }))
    .sort((a, b) => a.resourceTypeId.localeCompare(b.resourceTypeId));
}

/** Giờ mở cửa thực tế của ngày VN; null khi nghỉ lễ hoặc không có khung giờ (BR04). */
export function openingFor(
  branch: Pick<BranchConfig, 'openingHours' | 'holidays'>,
  date: string,
): { openAt: string; closeAt: string } | null {
  if (branch.holidays.includes(date)) return null;
  const window = branch.openingHours.find((item) => item.dayOfWeek === dayOfWeek(date));
  if (!window) return null;
  return {
    openAt: vietnamTimeToUtc(date, window.open),
    closeAt: vietnamTimeToUtc(date, window.close),
  };
}

export interface PlanningInput {
  branch: Branch;
  date: string;
  revision: number;
  services: (PlanningService & { isActive: boolean })[];
  resources: Resource[];
}
/**
 * BR06/ADR04: snapshot bất biến của một branch-day. Chỉ dịch vụ/tài nguyên đang active;
 * tài nguyên bảo trì vẫn có trong snapshot với status để booking tự loại.
 */
export function buildCatalogPlanning(input: PlanningInput): CatalogPlanning {
  if (!isLocalDate(input.date)) fail(400, 'VALIDATION_ERROR', 'Ngày không hợp lệ');
  if (!input.branch.isActive) fail(404, 'NOT_FOUND', 'Không tìm thấy chi nhánh');
  if (!Number.isInteger(input.revision) || input.revision < 1)
    fail(400, 'VALIDATION_ERROR', 'Revision không hợp lệ');
  const opening = openingFor(input.branch, input.date);
  const byId = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
  return {
    tenantId: input.branch.tenantId,
    branchId: input.branch.id,
    date: input.date,
    revision: input.revision,
    openAt: opening?.openAt ?? null,
    closeAt: opening?.closeAt ?? null,
    services: input.services
      .filter((service) => service.isActive)
      .map((service) => ({
        id: service.id,
        name: service.name,
        durationMinutes: service.durationMinutes,
        unitPrice: service.unitPrice,
        commissionRate: service.commissionRate,
        requirements: normalizeRequirements(service.requirements),
      }))
      .sort(byId),
    resources: input.resources
      .filter(
        (resource) =>
          resource.isActive &&
          resource.branchId === input.branch.id &&
          resource.tenantId === input.branch.tenantId,
      )
      .map((resource) => ({ ...resource }))
      .sort(byId),
  };
}
