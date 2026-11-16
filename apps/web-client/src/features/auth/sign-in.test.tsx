import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Login, Register } from './sign-in';
import { session } from '../../lib/auth';

afterEach(() => cleanup());

describe('customer sign-in screen', () => {
  it('shows inline validation and does not send invalid input', async () => {
    const login = vi.spyOn(session, 'login');
    const { container } = render(<Login />);

    fireEvent.change(container.querySelector('[name="email"]')!, {
      target: { value: 'not-an-email' },
    });
    fireEvent.change(container.querySelector('[name="password"]')!, { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    expect(await screen.findByText('Vui lòng nhập địa chỉ email hợp lệ.')).toBeTruthy();
    expect(screen.getByText('Mật khẩu cần từ 8 đến 128 ký tự.')).toBeTruthy();
    expect(login).not.toHaveBeenCalled();
  });

  it('shows a server authentication error and keeps the form available', async () => {
    vi.spyOn(session, 'login').mockRejectedValue(new Error('Thông tin đăng nhập không chính xác.'));
    const { container } = render(<Login />);

    fireEvent.change(container.querySelector('[name="email"]')!, {
      target: { value: 'khach@example.com' },
    });
    fireEvent.change(container.querySelector('[name="password"]')!, {
      target: { value: 'Matkhau123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    expect(await screen.findByText('Thông tin đăng nhập không chính xác.')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Đăng nhập' }).hasAttribute('disabled')).toBe(
        false,
      ),
    );
  });

  it('registers with the phone format shown in the form', async () => {
    const register = vi.spyOn(session, 'register').mockResolvedValue(undefined);
    const { container } = render(<Register />);

    fireEvent.change(container.querySelector('[name="fullName"]')!, {
      target: { value: 'Nguyễn An' },
    });
    fireEvent.change(container.querySelector('[name="phone"]')!, {
      target: { value: '0901234567' },
    });
    fireEvent.change(container.querySelector('[name="email"]')!, {
      target: { value: 'an@example.com' },
    });
    fireEvent.change(container.querySelector('[name="password"]')!, {
      target: { value: 'Matkhau123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo tài khoản' }));

    await waitFor(() =>
      expect(register).toHaveBeenCalledWith({
        fullName: 'Nguyễn An',
        phone: '0901234567',
        email: 'an@example.com',
        password: 'Matkhau123',
      }),
    );
    expect(location.pathname).toBe('/profile');
  });
});
