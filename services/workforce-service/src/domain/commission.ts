const RATE_SCALE = 10_000;
export type RateSource = 'STAFF' | 'SERVICE';

export interface Commission {
  id: string;
  appointmentItemId: string;
  staffId: string;
  branchId: string;
  baseAmount: number;
  appliedRate: number;
  rateSource: RateSource;
  amount: number;
  payPeriod: string;
  isAdjustment: boolean;
  originalId: string | null;
  reversesRecordId: string | null;
  note: string | null;
}

const vietnamMonth = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
});

export function isCommissionRate(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    return false;
  }
  return Math.round(value * RATE_SCALE) / RATE_SCALE === value;
}

export function commissionFromSnapshot(input: {
  unitPrice: number;
  staffRate: number | null;
  serviceRate: number | null;
  completedAt: string;
}) {
  const appliedRate = input.staffRate ?? input.serviceRate;
  if (appliedRate === null || appliedRate === 0) return null;

  const rateUnits = Math.round(appliedRate * RATE_SCALE);
  const period = vietnamMonth.formatToParts(new Date(input.completedAt));
  const year = period.find(({ type }) => type === 'year')!.value.padStart(4, '0');
  const month = period.find(({ type }) => type === 'month')!.value;
  return {
    baseAmount: input.unitPrice,
    appliedRate,
    rateSource: input.staffRate === null ? ('SERVICE' as const) : ('STAFF' as const),
    amount: Math.floor((input.unitPrice * rateUnits + RATE_SCALE / 2) / RATE_SCALE),
    payPeriod: `${year}-${month}`,
  };
}
