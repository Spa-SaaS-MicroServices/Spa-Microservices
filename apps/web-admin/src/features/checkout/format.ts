const TIME_ZONE = 'Asia/Ho_Chi_Minh';
const NUMBER = new Intl.NumberFormat('vi-VN');
const PERCENT = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
const DATE_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const DATE_TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour12: false,
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Amounts in the contracts are integer VND computed by the server; never recompute them here. */
export function formatVnd(amount: number): string {
  return `${NUMBER.format(amount)} đ`;
}

/** taxRate is a fraction with 4 decimals (multipleOf 0.0001). */
export function formatTaxRate(rate: number): string {
  return `${PERCENT.format(Math.round(rate * 10000) / 100)}%`;
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const parts = Object.fromEntries(
    DATE_TIME.formatToParts(new Date(value)).map((part) => [part.type, part.value]),
  );
  return `${parts.hour}:${parts.minute} ${parts.day}/${parts.month}/${parts.year}`;
}

/** YYYY-MM-DD of the given instant in Vietnam (the transactions filter uses business dates). */
export function todayInVietnam(now = new Date()): string {
  return DATE_PARTS.format(now);
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

export const methodLabels = { CASH: 'Tiền mặt', CARD: 'Thẻ ngân hàng (POS)' } as const;

export const invoiceStatusLabels = { UNPAID: 'Chưa thanh toán', PAID: 'Đã thanh toán' } as const;

const TEMPLATE_LABELS: Record<string, string> = {
  'appointment-confirmation': 'Xác nhận lịch hẹn',
  'appointment-cancelled': 'Hủy lịch hẹn',
  'appointment-reminder-24h': 'Nhắc lịch trước 24 giờ',
  'appointment-reminder-1h': 'Nhắc lịch trước 1 giờ',
};

export function templateLabel(template: string): string {
  return TEMPLATE_LABELS[template] ?? template;
}

export const emailStatusLabels: Record<string, string> = {
  QUEUED: 'Đang chờ gửi',
  SENT: 'Đã gửi',
  FAILED: 'Gửi lỗi',
  SKIPPED: 'Bỏ qua',
};
