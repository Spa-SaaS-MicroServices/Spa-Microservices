/**
 * API cho Member-3 (feature workforce, màn /my-schedule của KTV) — transport và luồng item
 * thuộc contract booking do Member-4 sở hữu (docs/03-web-apps.md mục 2). Workforce import từ
 * module này thay vì gọi fetch riêng hoặc chép state machine:
 *
 *   import { bookingStaffApi, MyItemStatusControl } from '../booking/staff-items';
 *   const { items } = await bookingStaffApi.loadMyItems('2026-11-23', '2026-11-29');
 *   <MyItemStatusControl item={item} onChanged={reload} />
 *
 * Server chỉ trả item gán cho tài khoản KTV đang đăng nhập; DTO không có commission/SĐT.
 */
import { bookingAdminApi, type AssignedAppointmentItem, type ItemStatus } from './api';
import { ItemStatusControl, itemActionLabels, nextItemStatus } from './item-status';
import { loadAllPages } from './use-async';

export type { Appointment, AssignedAppointmentItem, AssignedItemPage, ItemStatus } from './api';
export { appointmentStatusLabels, itemStatusLabels } from './labels';
export { ItemStatusBadge, StatusBadge } from './ui';
export { ItemStatusControl, itemActionLabels, nextItemStatus };

export const bookingStaffApi = {
  /** GET /booking/me/appointment-items?from&to (ngày VN), một trang. */
  myItems: bookingAdminApi.myItems,
  /** PATCH /booking/me/appointment-items/{itemId}/status với Idempotency-Key của caller. */
  setMyItemStatus: (itemId: string, status: ItemStatus, idempotencyKey: string) =>
    bookingAdminApi.setMyItemStatus(itemId, status, idempotencyKey),
  /** Đọc các trang trong khoảng ngày đã chọn, mỗi request tối đa 100 item. */
  loadMyItems: (from: string, to: string) =>
    loadAllPages((page) => bookingAdminApi.myItems({ from, to, page, pageSize: 100 })),
};

/** Nút "Bắt đầu"/"Hoàn tất" cho item được giao, gọi endpoint /me của KTV. */
export function MyItemStatusControl({
  item,
  onChanged,
  onConflict,
}: {
  item: AssignedAppointmentItem;
  onChanged: () => void;
  onConflict?: () => void;
}) {
  return (
    <ItemStatusControl
      item={item}
      appointmentStatus={item.appointmentStatus}
      send={(status, key) => bookingStaffApi.setMyItemStatus(item.id, status, key)}
      onChanged={onChanged}
      onConflict={onConflict ?? onChanged}
    />
  );
}
