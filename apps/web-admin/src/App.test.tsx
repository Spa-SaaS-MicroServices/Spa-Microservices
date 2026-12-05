import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';
import * as platformApi from './features/platform/api';
import * as auth from './lib/auth';
import type { Role } from './lib/routes';

function signIn(role: Role) {
  vi.spyOn(auth, 'useAuth').mockReturnValue({
    user: {
      id: 'user-id',
      email: 'staff@example.com',
      role,
      tenantId: 'tenant-id',
      branchId: 'branch-id',
      customerId: null,
      tokenVersion: 1,
    },
    loading: false,
    error: '',
  });
}

afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
});

it.each<[Role, string, string]>([
  ['SUPER_ADMIN', '/platform', 'Tổng quan'],
  ['TENANT_OWNER', '/platform/workspace', 'Không gian spa'],
  ['BRANCH_MANAGER', '/booking/calendar', 'Lịch hẹn'],
  ['RECEPTIONIST', '/booking/calendar', 'Lịch hẹn'],
  ['STAFF', '/my-schedule', 'Lịch của tôi'],
])('shows the work menu for %s and routes / to %s', (role, path, label) => {
  signIn(role);
  const navigate = vi.spyOn(auth, 'navigate').mockImplementation(() => {});

  render(<App />);

  const menu = within(screen.getByRole('navigation', { name: 'Điều hướng chính' }));
  expect(menu.queryByRole('link', { name: 'Trang chính' })).toBeNull();
  expect(screen.getAllByRole('link').some((link) => link.getAttribute('href') === '/')).toBe(false);
  expect(menu.getAllByRole('link', { name: label })).toHaveLength(1);
  expect(menu.getByRole('link', { name: label }).getAttribute('href')).toBe(path);
  expect(Boolean(menu.queryByRole('link', { name: 'Gói sử dụng' }))).toBe(role === 'SUPER_ADMIN');
  expect(navigate).toHaveBeenCalledWith(path);
  navigate.mockClear();
  fireEvent.click(menu.getByRole('link', { name: label }));
  expect(navigate).toHaveBeenCalledWith(path);
});

it('renders the plans route within the admin workspace and marks the link active', async () => {
  signIn('SUPER_ADMIN');
  const get = vi.spyOn(platformApi, 'get').mockResolvedValue({ items: [] });
  history.replaceState(null, '', '/platform/plans');

  render(<App />);

  const plans = screen.getByRole('link', { name: 'Gói sử dụng' });
  expect(plans.getAttribute('aria-current')).toBe('page');
  expect(plans.closest('.admin-workspace')).toBeTruthy();
  expect(await screen.findByRole('heading', { name: 'Gói sử dụng' })).toBeTruthy();
  expect(get).toHaveBeenCalledWith('admin/plans?pageSize=100');
});

it('discloses the admin menu and closes it when Escape is pressed', () => {
  signIn('SUPER_ADMIN');
  vi.spyOn(auth, 'navigate').mockImplementation(() => {});
  render(<App />);
  const toggle = screen.getByRole('button', { name: 'Menu điều hướng' });
  const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '');

  expect(panel?.contains(screen.getByRole('navigation', { name: 'Điều hướng chính' }))).toBe(true);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(toggle, { key: 'Escape' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(toggle);
});
