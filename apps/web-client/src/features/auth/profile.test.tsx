import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Profile } from './profile';
import { authApi } from './api';

afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
});

describe('customer profile screen', () => {
  it('loads and saves the customer-owned profile', async () => {
    const profile = {
      id: 'profile-1',
      fullName: 'Nguyễn An',
      phone: '0901234567',
      healthNotes: null,
    };
    const load = vi.spyOn(authApi, 'profile').mockResolvedValue(profile);
    const save = vi.spyOn(authApi, 'updateProfile').mockImplementation(async (input) => ({
      ...profile,
      ...input,
      healthNotes: input.healthNotes ?? null,
    }));
    const { container } = render(<Profile />);

    await waitFor(() => expect(screen.getByText('Nguyễn An')).toBeTruthy());
    expect(load).toHaveBeenCalledOnce();
    fireEvent.change(container.querySelector('[name="fullName"]')!, {
      target: { value: 'Nguyễn An Bình' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        { fullName: 'Nguyễn An Bình', phone: '0901234567', healthNotes: null },
        expect.any(String),
      ),
    );
    expect(await screen.findByText('Đã lưu hồ sơ thành công.')).toBeTruthy();
  });
});
