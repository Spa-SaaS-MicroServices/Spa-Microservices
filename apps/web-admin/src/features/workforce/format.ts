import type { BranchName, Commission } from './api';

const timeZone = 'Asia/Ho_Chi_Minh';
const dateKey = new Intl.DateTimeFormat('en-CA', {
  timeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const dateDisplay = new Intl.DateTimeFormat('vi-VN', { timeZone, dateStyle: 'short' });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
const money = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat('vi-VN', { style: 'percent', maximumFractionDigits: 2 });

export const today = (now = new Date()) => dateKey.format(now);
export const dateText = (date: string) => dateDisplay.format(new Date(date));
export const localTime = (dateTime: string) => clock.format(new Date(dateTime));
export function localClock(dateTime: string) {
  const date = new Date(dateTime);
  return `${localTime(dateTime)}:${date.toISOString().slice(17, 23)}`;
}
export const utcTime = (date: string, time: string) =>
  new Date(`${date}T${time}+07:00`).toISOString();
export const vnd = (amount: number) => `${money.format(amount)} ₫`;
export const rate = (value: number) => percent.format(value);

export function addDays(date: string, days: number) {
  const value = new Date(date);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function weekOf(date: string) {
  const offset = (new Date(date).getUTCDay() + 6) % 7;
  const from = addDays(date, -offset);
  return { from, to: addDays(from, 6) };
}

export function branchName(branches: readonly BranchName[], branchId: string) {
  return branches.find((branch) => branch.id === branchId)?.name ?? branchId;
}

export function commissionKind(record: Commission) {
  if (record.reversesRecordId) return 'Hoàn điều chỉnh';
  return record.isAdjustment ? 'Điều chỉnh giảm' : 'Hoa hồng gốc';
}
