export const routeLabels: Record<string, string> = {
  '/platform': 'Tổng quan',
  '/platform/tenants': 'Duyệt & quản lý spa',
  '/platform/plans': 'Gói sử dụng',
  '/platform/owners': 'Tài khoản chủ spa',
  '/platform/workspace': 'Không gian spa',
  '/platform/legal': 'Hồ sơ pháp lý',
  '/platform/staff': 'Tài khoản nhân sự',
  '/profile': 'Hồ sơ',
  '/catalog/branches': 'Chi nhánh',
  '/catalog/services': 'Dịch vụ',
  '/catalog/resources': 'Tài nguyên',
  '/catalog/planning': 'Công bố danh mục',
  '/workforce/staff': 'Nhân viên',
  '/workforce/shifts': 'Ca làm',
  '/workforce/commissions': 'Hoa hồng',
  '/my-schedule': 'Lịch của tôi',
  '/my-commissions': 'Hoa hồng của tôi',
  '/booking/calendar': 'Lịch hẹn',
  '/booking/new': 'Đặt lịch',
  '/booking/appointments': 'Lịch hẹn của tôi',
  '/checkout': 'Thu ngân',
  '/checkout/transactions': 'Giao dịch',
  '/checkout/invoices': 'Hóa đơn của tôi',
};
export function safeReturnTo(value: string | null) {
  if (!value?.startsWith('/')) return '/';
  try {
    const url = new URL(value, 'https://app.invalid');
    if (
      url.origin !== 'https://app.invalid' ||
      url.pathname.startsWith('/login') ||
      url.pathname.startsWith('/register')
    )
      return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}
