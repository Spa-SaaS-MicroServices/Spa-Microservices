// Giữ file này giống hệt ở web-admin và web-client. Ánh xạ lỗi contract → thông báo tiếng Việt.
import { ApiError } from '../../lib/session';

export type ProblemKind =
  | 'validation'
  | 'unauthenticated'
  | 'forbidden'
  | 'notFound'
  | 'conflict'
  | 'unavailable'
  | 'unknown';

export interface Problem {
  kind: ProblemKind;
  status: number;
  code: string;
  message: string;
}

/** Mã nghiệp vụ trong docs/contracts/README.md; message server được dùng khi không có ở đây. */
const MESSAGES: Record<string, string> = {
  SLOT_TAKEN:
    'Khung giờ vừa được đặt hoặc không còn đủ KTV/tài nguyên. Vui lòng chọn giờ khác; các lựa chọn khác vẫn được giữ.',
  SLOT_HOLD_EXPIRED: 'Thời gian giữ chỗ đã hết. Vui lòng chọn lại giờ.',
  PLANNING_DAY_NOT_PUBLISHED: 'Chi nhánh chưa mở lịch cho ngày này. Vui lòng chọn ngày khác.',
  APPOINTMENT_INVALID_TRANSITION:
    'Trạng thái lịch hẹn vừa thay đổi nên không thể thực hiện thao tác này. Dữ liệu đã được tải lại.',
  ITEMS_NOT_DONE: 'Còn dịch vụ chưa hoàn tất nên chưa thể kết thúc lịch hẹn.',
  CANCELLATION_WINDOW_CLOSED:
    'Đã quá thời hạn tự đổi hoặc hủy lịch trực tuyến. Vui lòng liên hệ chi nhánh để được hỗ trợ.',
  IDEMPOTENCY_CONFLICT: 'Yêu cầu trùng với một thao tác khác. Vui lòng thử lại.',
  REQUEST_IN_PROGRESS: 'Yêu cầu trước đó đang được xử lý. Vui lòng đợi giây lát rồi thử lại.',
  TENANT_SUSPENDED: 'Spa đang tạm ngừng hoạt động nên chưa thể đặt hoặc thay đổi lịch.',
  DEPENDENCY_UNAVAILABLE:
    'Hệ thống tạm thời chưa phản hồi. Lựa chọn của bạn vẫn được giữ, vui lòng thử lại.',
};

const BY_STATUS: Record<number, [ProblemKind, string]> = {
  400: ['validation', 'Thông tin chưa hợp lệ. Vui lòng kiểm tra lại.'],
  401: ['unauthenticated', 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'],
  403: ['forbidden', 'Bạn không có quyền xem hoặc thao tác dữ liệu này.'],
  404: ['notFound', 'Không tìm thấy dữ liệu trong phạm vi của bạn.'],
  409: ['conflict', 'Dữ liệu vừa thay đổi. Vui lòng tải lại và thử lại.'],
  429: ['unavailable', 'Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút.'],
  503: ['unavailable', MESSAGES.DEPENDENCY_UNAVAILABLE],
};

/** Mock contract trả message chung chung; khi đó dùng message theo mã/HTTP status. */
const GENERIC_SERVER_MESSAGES = new Set(['Yêu cầu không thể thực hiện', '']);

export function describeError(error: unknown): Problem {
  if (!(error instanceof ApiError))
    return {
      kind: 'unknown',
      status: 0,
      code: 'UNKNOWN',
      message: 'Đã có lỗi xảy ra. Vui lòng thử lại.',
    };
  const [kind, fallback] = BY_STATUS[error.status] ?? [
    error.status >= 500 ? 'unavailable' : 'unknown',
    'Đã có lỗi xảy ra. Vui lòng thử lại.',
  ];
  const server = GENERIC_SERVER_MESSAGES.has(error.message) ? '' : error.message;
  // VALIDATION_ERROR mang chi tiết trường cụ thể nên ưu tiên message server.
  const message =
    error.status === 400 ? server || fallback : (MESSAGES[error.code] ?? (server || fallback));
  return { kind, status: error.status, code: error.code, message };
}

export function errorText(error: unknown): string {
  return describeError(error).message;
}

/** 409: dữ liệu/slot thay đổi → giữ form, tải lại slot hoặc trạng thái. */
export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

/** Lỗi tạm thời: giữ nguyên lựa chọn và cho thử lại với cùng Idempotency-Key. */
export function isRetryable(error: unknown): boolean {
  return (
    !(error instanceof ApiError) ||
    error.status >= 500 ||
    error.status === 429 ||
    error.code === 'REQUEST_IN_PROGRESS'
  );
}

export function hasCode(error: unknown, ...codes: string[]): boolean {
  return error instanceof ApiError && codes.includes(error.code);
}
