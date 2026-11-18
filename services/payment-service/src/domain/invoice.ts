/**
 * Pure invoice arithmetic (BR16/BR17, F22). No framework/persistence imports.
 * Money is integer VND; tax rate has at most 4 decimals, so the calculation is
 * done in integer basis points to match Postgres `round(subtotal * tax_rate)`.
 */
export const MAX_VND = 999_999_999;
const RATE_SCALE = 10_000;
const MAX_SERVICE_NAME = 120;

export type AppointmentItemStatus = 'PENDING' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';

export interface BillableItemSnapshot {
  readonly appointmentItemId: string;
  readonly serviceName: string;
  readonly unitPrice: number;
  readonly status: AppointmentItemStatus;
}

export interface InvoiceLine {
  readonly appointmentItemId: string;
  readonly serviceName: string;
  readonly quantity: 1;
  readonly unitPrice: number;
  readonly lineTotal: number;
}

export interface InvoiceAmounts {
  readonly lines: readonly InvoiceLine[];
  readonly subtotal: number;
  readonly taxRate: number;
  readonly taxAmount: number;
  readonly total: number;
  readonly depositApplied: 0;
  readonly amountDue: number;
  /** BR17: a zero-total invoice is PAID on creation and never gets a 0đ transaction. */
  readonly settledOnCreate: boolean;
}

export type InvoiceRuleCode =
  | 'INVOICE_INVALID_TAX_RATE'
  | 'INVOICE_INVALID_PRICE'
  | 'INVOICE_DUPLICATE_ITEM'
  | 'INVOICE_INVALID_SERVICE_NAME'
  | 'INVOICE_NO_DONE_ITEM'
  | 'INVOICE_AMOUNT_OUT_OF_RANGE';

export class InvoiceRuleError extends Error {
  constructor(
    public readonly code: InvoiceRuleCode,
    message: string,
  ) {
    super(message);
  }
}

function toBasisPoints(taxRate: number): number {
  const scaled = taxRate * RATE_SCALE;
  const basisPoints = Math.round(scaled);
  const hasAtMostFourDecimals = Math.abs(scaled - basisPoints) < 1e-6;
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1 || !hasAtMostFourDecimals) {
    throw new InvoiceRuleError(
      'INVOICE_INVALID_TAX_RATE',
      'Thuế suất phải từ 0 đến 1 và tối đa 4 chữ số thập phân',
    );
  }
  return basisPoints;
}

function assertVnd(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_VND) {
    throw new InvoiceRuleError('INVOICE_INVALID_PRICE', 'Đơn giá phải là số nguyên VNĐ hợp lệ');
  }
}

/** Matches invoice_item.service_name: varchar(120), not blank; NUL cannot be stored in text. */
function assertServiceName(name: string): void {
  if (name.trim().length === 0 || name.length > MAX_SERVICE_NAME || name.includes('\u0000')) {
    throw new InvoiceRuleError('INVOICE_INVALID_SERVICE_NAME', 'Tên dịch vụ không hợp lệ');
  }
}

function toLines(items: readonly BillableItemSnapshot[]): InvoiceLine[] {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.appointmentItemId)) {
      throw new InvoiceRuleError('INVOICE_DUPLICATE_ITEM', 'Một dịch vụ xuất hiện hai lần');
    }
    seen.add(item.appointmentItemId);
    assertVnd(item.unitPrice);
    if (item.status === 'DONE') assertServiceName(item.serviceName);
  }
  return items
    .filter((item) => item.status === 'DONE')
    .map((item) => ({
      appointmentItemId: item.appointmentItemId,
      serviceName: item.serviceName,
      quantity: 1 as const,
      unitPrice: item.unitPrice,
      lineTotal: item.unitPrice,
    }));
}

/** Half-up rounding of subtotal * basisPoints / 10000 using integers only. */
function taxFor(subtotal: number, basisPoints: number): number {
  return Math.floor((subtotal * basisPoints + RATE_SCALE / 2) / RATE_SCALE);
}

export function calculateInvoice(
  items: readonly BillableItemSnapshot[],
  taxRate: number,
): InvoiceAmounts {
  const basisPoints = toBasisPoints(taxRate);
  const lines = toLines(items);
  if (lines.length === 0) {
    throw new InvoiceRuleError('INVOICE_NO_DONE_ITEM', 'Hóa đơn cần ít nhất một dịch vụ đã xong');
  }
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const taxAmount = taxFor(subtotal, basisPoints);
  const total = subtotal + taxAmount;
  if (total > MAX_VND) {
    throw new InvoiceRuleError(
      'INVOICE_AMOUNT_OUT_OF_RANGE',
      'Tổng hóa đơn vượt giới hạn hợp đồng 999.999.999 đ',
    );
  }
  return {
    lines,
    subtotal,
    taxRate: basisPoints / RATE_SCALE,
    taxAmount,
    total,
    depositApplied: 0,
    amountDue: total,
    settledOnCreate: total === 0,
  };
}
