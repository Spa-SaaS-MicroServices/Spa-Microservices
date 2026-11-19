# Kiểm thử issue #24 — 2026-11-19

Các suite hiện có đều PASS. Kiểm chứng bổ sung qua consumer thật tái hiện lỗi B10: rate `0.0003` hợp lệ bị payment/notification từ chối; trường hợp này chưa đạt nghiệm thu tích hợp.

## Lệnh và kết quả

| Kiểm tra                                              | Kết quả                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------- |
| `pnpm format:check`                                   | PASS                                                                      |
| `pnpm check:contracts`                                | PASS, 6 OpenAPI / 96 operations và event schema                           |
| `pnpm check:boundaries`                               | PASS                                                                      |
| `pnpm typecheck`                                      | PASS                                                                      |
| `pnpm build`                                          | PASS, 10 packages                                                         |
| `pnpm test`                                           | PASS toàn workspace; riêng booking 44/44                                  |
| `pnpm --filter @spa/booking-service test:integration` | PASS 39/39: schema/RLS/concurrency 13, booking 10, lifecycle 11, outbox 5 |
| `git diff --check`                                    | PASS                                                                      |

Test booking xác minh rollback đổi lịch khi chỗ bận hoặc ghi outbox lỗi; giữ snapshot giá/rate/tên và ID; boundary đúng 2 giờ/thiếu 1 ms theo đồng hồ DB; scope tenant/branch/customer/KTV, kể cả điều động; history, no-show/hủy nhả occupancy; DONE/checkout đồng thời chỉ phát một event; checkout 202; ADR14 và snapshot khách cũ; lease/fencing/ACK từng đích và mất kết nối Redis rồi phục hồi.

## Booking → queue → consumer thật

Lệnh bổ sung: `node /private/tmp/spa-booking-cross-service.cjs`. Harness nằm ngoài repository; payment và notification chạy bằng entrypoint `dist/main.js` trong hai tiến trình riêng. Booking dùng HTTP thật, PostgreSQL outbox thật và BullMQ/Redis thật.

| Tình huống                                                | Quan sát                                                                                                                                                            |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tạo → đổi → check-in → item IN_PROGRESS → DONE → checkout | HTTP 202; payment lưu subtotal 500.000đ, thuế 40.000đ, tổng **540.000đ**; notification lưu projection COMPLETED với version khớp booking                            |
| Giao lại cùng completed envelope/eventId bằng job khác    | Vẫn đúng một invoice/projection và một inbox row cho event ở mỗi consumer                                                                                           |
| Booking ngày mới có service/staff rate `0.0003`           | Booking lưu và phát đúng snapshot; payment quarantine completed với `UNSUPPORTED_SCHEMA`, **không tạo invoice**; notification quarantine created/completed cùng lỗi |

Harness exit 0 vì đã assert cả việc tái hiện lỗi; kết quả này không có nghĩa trường hợp rate hợp lệ đã PASS nghiệp vụ.

## Lỗi B10 đã xác nhận

`0.0003` có bốn chữ số thập phân, hợp lệ theo BR05/event contract. Consumer kiểm phép chia nguyên tuyệt đối, trong khi JavaScript cho `0.0003 / 0.0001 = 2.9999999999999996`.

- Payment: [completed-event.ts](../payment-service/src/application/completed-event.ts), dòng 90–91.
- Notification: [appointment-event.ts](../notification-service/src/application/appointment-event.ts), dòng 91–92.

Kiểm riêng bằng parser và consumer handler thực tại cwd mỗi service: fixture gốc và rate `0.1234` được APPLIED; thay từng field `serviceCommissionRate`, `staffCommissionRate` hoặc `taxRate` thành `0.0003` đều QUARANTINED/UNSUPPORTED_SCHEMA, không ghi effect. Control sai hợp đồng `0.12345` vẫn bị từ chối đúng.

Script tái hiện: `/private/tmp/booking-rate-matrix.cjs`. Chạy `node /private/tmp/booking-rate-matrix.cjs payment` trong payment-service và `node /private/tmp/booking-rate-matrix.cjs notification` trong notification-service. JSON kết quả nằm tại `/private/tmp/booking-payment-rate-matrix.json` và `/private/tmp/booking-notification-rate-matrix.json`. Hai decoder thuộc phạm vi Member-5; đợt kiểm thử này không sửa source của các service đó.

## Môi trường và giới hạn

Các DB được tạo riêng trong PostgreSQL 16 dùng một lần, mỗi service chạy migration CLI và runtime role riêng NOSUPERUSER/NOBYPASSRLS; Redis 7 cũng dùng container tạm. Không thay DB demo/chung hoặc migration history. Đã xác minh dọn hết container và tiến trình consumer tạm.

Catalog/workforce hiện chỉ có scaffold, nên booking planning/identity dùng fake port theo contract. Chưa nghiệm thu hành trình qua HTTP catalog/workforce/identity thật, workforce commission consumer, giao diện #25 hoặc SMTP; notification dùng `MAIL_MODE=log`, không gửi email ngoài hệ thống. Các script/bằng chứng `/private/tmp` là artifact local tạm, không nằm trong repository.
