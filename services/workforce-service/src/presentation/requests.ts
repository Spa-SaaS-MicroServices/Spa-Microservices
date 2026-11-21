import { isCommissionRate } from '../domain/commission';
import {
  isLocalDate,
  uuidV4Pattern,
  validation,
  type ShiftInput,
  type StaffInput,
} from '../domain/scheduling';

type Fields = Record<string, unknown>;

function fields(input: unknown, allowed: readonly string[]): Fields {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return validation('Yêu cầu phải là một đối tượng');
  }
  const values = input as Fields;
  if (Object.keys(values).some((key) => !allowed.includes(key))) {
    validation('Yêu cầu có trường không được hỗ trợ');
  }
  return values;
}

export function uuid(input: unknown, name: string) {
  if (typeof input !== 'string' || !uuidV4Pattern.test(input)) {
    return validation(`${name} phải là UUID hợp lệ`);
  }
  return input.toLowerCase();
}

export function date(input: unknown, name = 'date') {
  if (typeof input !== 'string' || !isLocalDate(input)) {
    return validation(`${name} phải là ngày có thật theo định dạng YYYY-MM-DD`);
  }
  return input;
}

function utc(input: unknown, name: string) {
  const pattern = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?Z$/;
  if (typeof input !== 'string' || !pattern.test(input) || !isLocalDate(input.slice(0, 10))) {
    return validation(`${name} phải có định dạng thời gian UTC với hậu tố Z`);
  }
  return new Date(input).toISOString();
}

function pageNumber(input: unknown, fallback: number, max: number, name: string) {
  if (input === undefined) return fallback;
  if (typeof input !== 'string' || !/^\d+$/.test(input)) {
    return validation(`${name} phải là số nguyên hợp lệ`);
  }
  const value = Number(input);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    return validation(`${name} nằm ngoài giới hạn cho phép`);
  }
  return value;
}

function page(query: Fields) {
  return {
    page: pageNumber(query.page, 1, Math.floor(Number.MAX_SAFE_INTEGER / 100), 'page'),
    pageSize: pageNumber(query.pageSize, 20, 100, 'pageSize'),
  };
}

export function staffQuery(input: unknown) {
  const query = fields(input, ['branchId', 'page', 'pageSize']);
  return {
    ...page(query),
    branchId: query.branchId === undefined ? undefined : uuid(query.branchId, 'branchId'),
  };
}

export function dateQuery(input: unknown, branch = false) {
  const query = fields(
    input,
    branch ? ['branchId', 'from', 'to', 'page', 'pageSize'] : ['from', 'to', 'page', 'pageSize'],
  );
  const from = date(query.from, 'from');
  const to = date(query.to, 'to');
  if (from > to) validation('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc');
  return {
    ...page(query),
    from,
    to,
    branchId: query.branchId === undefined ? undefined : uuid(query.branchId, 'branchId'),
  };
}

export function staffInput(input: unknown): StaffInput {
  const body = fields(input, [
    'userId',
    'branchId',
    'fullName',
    'phone',
    'serviceIds',
    'commissionRate',
  ]);
  const { fullName, phone, commissionRate = null } = body;
  if (
    typeof fullName !== 'string' ||
    fullName.trim().length < 1 ||
    [...fullName.trim()].length > 120
  ) {
    return validation('Họ tên phải dài từ 1 đến 120 ký tự');
  }
  if (typeof phone !== 'string' || !/^0\d{9,10}$/.test(phone.trim())) {
    return validation('Số điện thoại phải có 10 hoặc 11 chữ số và bắt đầu bằng 0');
  }
  if (!Array.isArray(body.serviceIds)) return validation('Danh sách chuyên môn không hợp lệ');
  const serviceIds = Array.from(body.serviceIds, (value: unknown) => uuid(value, 'serviceId'));
  if (new Set(serviceIds).size !== serviceIds.length)
    validation('Danh sách chuyên môn có dịch vụ trùng');
  if (commissionRate !== null && !isCommissionRate(commissionRate))
    validation('Tỷ lệ hoa hồng không hợp lệ');
  return {
    userId: uuid(body.userId, 'userId'),
    branchId: uuid(body.branchId, 'branchId'),
    fullName: fullName.trim(),
    phone: phone.trim(),
    serviceIds,
    commissionRate,
  };
}

export function shiftInput(input: unknown): ShiftInput {
  const body = fields(input, ['staffId', 'branchId', 'date', 'startAt', 'endAt']);
  return {
    staffId: uuid(body.staffId, 'staffId'),
    branchId: uuid(body.branchId, 'branchId'),
    date: date(body.date),
    startAt: utc(body.startAt, 'startAt'),
    endAt: utc(body.endAt, 'endAt'),
  };
}

export function activeInput(input: unknown) {
  const { isActive } = fields(input, ['isActive']);
  if (typeof isActive !== 'boolean')
    return validation('Trạng thái hoạt động phải là true hoặc false');
  return isActive;
}

export function publishInput(input: unknown) {
  return date(fields(input, ['date']).date);
}

export function planningTenant(input: unknown) {
  return uuid(fields(input, ['tenantId']).tenantId, 'tenantId');
}

export function commissionQuery(input: unknown) {
  const query = fields(input, ['payPeriod', 'page', 'pageSize']);
  if (typeof query.payPeriod !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(query.payPeriod)) {
    return validation('Kỳ hoa hồng phải theo định dạng YYYY-MM');
  }
  return { ...page(query), payPeriod: query.payPeriod };
}

function reason(input: unknown) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value || [...value].length > 500) return validation('Lý do phải dài từ 1 đến 500 ký tự');
  return value;
}

export function adjustInput(input: unknown) {
  const body = fields(input, ['reduceBy', 'reason']);
  if (
    typeof body.reduceBy !== 'number' ||
    !Number.isSafeInteger(body.reduceBy) ||
    body.reduceBy < 1
  ) {
    return validation('Số tiền điều chỉnh phải là số nguyên dương');
  }
  return { reduceBy: body.reduceBy, reason: reason(body.reason) };
}

export function reversalInput(input: unknown) {
  return reason(fields(input, ['reason']).reason);
}

export interface RequestContext {
  headers: Record<string, string | undefined>;
  requestId: string;
}

export function mutation(request: RequestContext) {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 8 || key.length > 128) {
    return validation('Idempotency-Key phải dài từ 8 đến 128 ký tự');
  }
  return { key, requestId: request.requestId };
}
