import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';

vi.mock('./lib/auth', () => ({
  portal: 'ADMIN',
  useAuth: () => ({ user: { role: 'SUPER_ADMIN' }, loading: false, error: '' }),
  navigate: vi.fn(),
  session: { logout: vi.fn() },
}));
vi.mock('./lib/routes', () => {
  const routes = [
    { path: '/platform', roles: ['SUPER_ADMIN'], render: () => <p>Nội dung tổng quan</p> },
    { path: '/platform/tenants', roles: ['SUPER_ADMIN'], render: () => <p>Danh sách spa</p> },
  ];
  return {
    featureRoutes: routes,
    matchRoute: (path: string) => {
      const route = routes.find((r) => r.path === path);
      return route ? { route, params: {} } : null;
    },
  };
});
afterEach(cleanup);
it('super admin has one overview entry without a duplicate home link', () => {
  window.history.replaceState({}, '', '/platform');
  render(<App />);
  expect(screen.getAllByRole('link', { name: 'Tổng quan' })).toHaveLength(1);
  expect(screen.queryByRole('link', { name: 'Trang chính' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Tổng quan' }).getAttribute('aria-current')).toBe('page');
});
