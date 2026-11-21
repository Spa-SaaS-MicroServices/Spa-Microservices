import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/session';
import { bookingAdminApi, type AssignedAppointmentItem } from './api';
import { ItemStatusControl, nextItemStatus } from './item-status';
import { bookingStaffApi, MyItemStatusControl } from './staff-items';
import { APPOINTMENT, appointment, BRANCH, item, page } from './test-fixtures';

afterEach(cleanup);

const assigned = (overrides: Partial<AssignedAppointmentItem> = {}): AssignedAppointmentItem => ({
  ...item(),
  appointmentId: APPOINTMENT,
  appointmentCode: 'APT-20261123-0001',
  branchId: BRANCH,
  customerName: 'Nguyễn An',
  appointmentStatus: 'IN_PROGRESS',
  ...overrides,
});

describe('item state machine shared with workforce /my-schedule (BR12)', () => {
  it('only advances PENDING → IN_PROGRESS → DONE while the appointment is in progress', () => {
    expect(nextItemStatus({ status: 'PENDING' }, 'IN_PROGRESS')).toBe('IN_PROGRESS');
    expect(nextItemStatus({ status: 'IN_PROGRESS' }, 'IN_PROGRESS')).toBe('DONE');
    expect(nextItemStatus({ status: 'DONE' }, 'IN_PROGRESS')).toBeNull();
    expect(nextItemStatus({ status: 'CANCELLED' }, 'IN_PROGRESS')).toBeNull();
    for (const status of ['CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'] as const)
      expect(nextItemStatus({ status: 'PENDING' }, status)).toBeNull();
  });

  it('renders nothing when no transition is allowed', () => {
    const { container } = render(
      <ItemStatusControl
        item={item({ status: 'PENDING' })}
        appointmentStatus="CONFIRMED"
        send={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    expect(container.textContent).toBe('');
  });

  it('sends once on double-click and reuses the key when retrying after a failure', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'x'))
      .mockResolvedValueOnce(appointment({ status: 'IN_PROGRESS' }));
    const onChanged = vi.fn();
    render(
      <ItemStatusControl
        item={item()}
        appointmentStatus="IN_PROGRESS"
        send={send}
        onChanged={onChanged}
      />,
    );
    const button = screen.getByRole('button', { name: 'Bắt đầu Massage thư giãn' });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(send.mock.calls[1]).toEqual(['IN_PROGRESS', send.mock.calls[0][1]]);
  });

  it('asks the caller to reload on 409 conflicts', async () => {
    const onConflict = vi.fn();
    render(
      <ItemStatusControl
        item={item({ status: 'IN_PROGRESS' })}
        appointmentStatus="IN_PROGRESS"
        send={vi.fn().mockRejectedValue(new ApiError(409, 'APPOINTMENT_INVALID_TRANSITION', 'x'))}
        onChanged={vi.fn()}
        onConflict={onConflict}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tất Massage thư giãn' }));
    await waitFor(() => expect(onConflict).toHaveBeenCalled());
    expect(screen.getByText(/Trạng thái lịch hẹn vừa thay đổi/)).toBeTruthy();
  });
});

describe('staff API exported for Member-3', () => {
  it('lists assigned items across pages and updates them through /booking/me', async () => {
    const list = vi
      .spyOn(bookingAdminApi, 'myItems')
      .mockResolvedValueOnce(page([assigned()], 2, 1, 100))
      .mockResolvedValueOnce(
        page([assigned({ id: '70000000-0000-4000-8000-000000000006' })], 2, 2, 100),
      );
    const result = await bookingStaffApi.loadMyItems('2026-11-23', '2026-11-29');
    expect(result.items).toHaveLength(2);
    expect(list).toHaveBeenNthCalledWith(2, {
      from: '2026-11-23',
      to: '2026-11-29',
      page: 2,
      pageSize: 100,
    });

    const update = vi
      .spyOn(bookingAdminApi, 'setMyItemStatus')
      .mockResolvedValue(appointment({ status: 'IN_PROGRESS' }));
    const onChanged = vi.fn();
    render(
      <MyItemStatusControl item={assigned({ status: 'IN_PROGRESS' })} onChanged={onChanged} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tất Massage thư giãn' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(update).toHaveBeenCalledWith(item().id, 'DONE', expect.any(String));
  });

  it('hides actions for items of appointments not checked in yet', () => {
    const { container } = render(
      <MyItemStatusControl
        item={assigned({ appointmentStatus: 'CONFIRMED' })}
        onChanged={vi.fn()}
      />,
    );
    expect(container.textContent).toBe('');
  });
});
