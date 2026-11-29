// Set VITE_API_BASE_URL=http://localhost:4010/api for contract mocks.
// All feature adapters receive the same base; no service URLs in components.
const configuredBase = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:3000/api';
const parsed = new URL(configuredBase, window.location.origin);
if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Địa chỉ API không hợp lệ');
export const apiBaseUrl = parsed.href.replace(/\/$/, '');

const adminBase = new URL(import.meta.env.VITE_ADMIN_PORTAL_URL ?? window.location.origin);
if (!['http:', 'https:'].includes(adminBase.protocol))
  throw new Error('Địa chỉ cổng quản trị không hợp lệ');
if (!import.meta.env.VITE_ADMIN_PORTAL_URL) {
  if (adminBase.port === '13174') adminBase.port = '13173';
  else if (adminBase.port === '5174') adminBase.port = '5173';
}
export const adminLoginUrl = new URL('/login', adminBase).href;
