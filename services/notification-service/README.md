# Notification — triển khai Sprint 1

Phạm vi P0: email xác nhận/hủy/nhắc 24h/1h và nhật ký gửi (BR18, FR-BOOK-05, FR-NOTI-01/05), nhận event từ booking qua outbox → BullMQ → inbox. Không push/in-app/SMS.

## Trạng thái T-M5-D1 (issue #29)

Đã có: config/DataSource/CLI migration riêng, migration khởi tạo `1794896533968-InitialNotification` (DB2), port ở `src/application/ports.ts` (store, mail sender, scheduler, clock), fixture event + danh mục case ở `test/fixtures/events/`. **Chưa có** consumer, planner, worker SMTP hay endpoint `/logs`: đó là T-M5-D3 (#31). Health vẫn là scaffold.

## Rà soát contract D1

Đối chiếu `docs/contracts/notification-service.openapi.yaml` 1.0.1, `events.md` §1–3, BR18 và `docs/02-architecture.md` §3.

| #   | Kết quả                                                                                                                                                                                                                                                        | Xử lý                                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| N1  | **Lệch contract:** schema `Notification.recipient` là bắt buộc, `format: email`, không nullable. Nhưng BR18 và `email_request.recipient` cho phép null với khách vãng lai không email (status SKIPPED). Dòng SKIPPED đó không serialize hợp lệ qua `GET /logs` | Cần quyết định trước #31. Đề xuất PR contract đổi `recipient` sang nullable (thay đổi contract, Member-1 + consumer web review). Chưa tự sửa |
| N2  | `Notification.status` không có `SENDING` trong khi state DB có `SENDING` (lease worker)                                                                                                                                                                        | Đề xuất API trả `SENDING` như `QUEUED`; không đổi contract                                                                                   |
| N3  | `appointment.cancelled.v1` bắt buộc `cause`/`reason` cả với NO_SHOW                                                                                                                                                                                            | Fixture NO_SHOW dùng `cause: CUSTOMER`, `reason` "Khách không đến"; consumer không gửi email hủy cho NO_SHOW                                 |
| N4  | Không có endpoint ghi HTTP trong P0                                                                                                                                                                                                                            | Không tạo `idempotency_record`/`audit_log` (kiến trúc §2: chỉ service có write)                                                              |
| N5  | `dead_letter` có ở `events.md` §2 nhưng không có trong bảng dữ liệu kiến trúc                                                                                                                                                                                  | Migration tạo theo `events.md`; nhờ Member-1 bổ sung model docs                                                                              |

## Schema (migration DB2)

`appointment_projection`, `email_request`, `notification_log`, `inbox_event`, `dead_letter` theo `docs/02-architecture.md` §3.

- `appointment_projection.schedule_version` lưu `aggregateVersion` cao nhất đã áp; `email_request.schedule_version` là version mà request được lập. Event có version không cao hơn projection là STALE, chỉ ghi inbox.
- `UNIQUE(tenant_id, appointment_id, schedule_version, template)`: không gửi trùng theo appointment/version/template (BR18). `recipient IS NULL ⇒ state = SKIPPED`. Log `SENT` bắt buộc có `sent_at`; log có thêm `UNKNOWN` cho SMTP timeout mơ hồ (kiến trúc §3: at-least-once, không tự retry).
- Runtime `notification_app` chỉ `UPDATE(state, attempts, last_error, lease_until, updated_at, version)` trên `email_request`, không đổi được recipient/template/due; `notification_log`, `inbox_event`, `dead_letter` append-only.
- `SENT`/`SKIPPED` là trạng thái cuối (trigger `email_request_terminal_state`), worker cũ hoặc replay không đưa email đã gửi về QUEUED được. `SENDING` bắt buộc có `lease_until`. `UNIQUE(tenant_id, email_request_id, attempt_no)` trên log: retry sau crash không nhân đôi dòng log.
- FORCE RLS theo `SET LOCAL` `app.role`/`app.tenant_id`/`app.branch_id`: `EVENT_WORKER` ghi; đọc log: SA toàn nền tảng, TO trong tenant, BM chỉ branch mình; projection chỉ worker.
- `EMAIL_DISPATCHER` chỉ được **đọc** request `QUEUED`/`SENDING` ở mọi tenant để quét việc tới hạn và thu hồi lease hết hạn (khi Redis mất delayed job). Nó không ghi được; mỗi request được claim và gửi trong transaction riêng với context `EVENT_WORKER` + tenant của dòng đó.

`down()` chỉ chạy khi mọi bảng rỗng (kiểm với `row_security = off`).

## Database CLI

```powershell
$env:DB_HOST = 'localhost'; $env:DB_PORT = '55432'; $env:DB_NAME = 'notification_db'
$env:DB_USER = 'notification_app'   # DB_PASSWORD: runtime local
# DB_MIGRATION_USER / DB_MIGRATION_PASSWORD: credential migration riêng
pnpm --filter @spa/notification-service db:sql
pnpm --filter @spa/notification-service db:show
pnpm --filter @spa/notification-service db:migrate
```

Ràng buộc config giống payment: chỉ `notification_db` hoặc `notification_*_test`, runtime bắt buộc `notification_app`, migration credential riêng, mode `each`.

## Danh mục case event (`test/fixtures/events/cases.json`)

Tiền tố `76000000-` cho appointment/item/event của suite notification. `effect` mô tả ý định consumer: `QUEUED`, `SKIPPED_NO_RECIPIENT`, `SUPERSEDED_IF_NOT_SENT` (chỉ chuyển SKIPPED nếu request còn QUEUED; đã SENT thì giữ nguyên).

| Case     | Giao lần lượt                              | Kết quả mong đợi                                              |
| -------- | ------------------------------------------ | ------------------------------------------------------------- |
| NOTI-E01 | created v1                                 | xác nhận ngay, nhắc 24h và 1h trước giờ hẹn                   |
| NOTI-E02 | created v1 hai lần                         | APPLIED, DUPLICATE; không nhân đôi email                      |
| NOTI-E03 | created v1 → rescheduled v2                | nhắc v1 bị thay, nhắc v2 theo giờ mới, không gửi xác nhận lại |
| NOTI-E04 | created → rescheduled → cancelled v3       | mọi nhắc còn chờ bị thay, gửi email hủy                       |
| NOTI-E05 | cancelled v3 → rescheduled v2 → created v1 | APPLIED, STALE, STALE: chỉ email hủy (latest wins)            |
| NOTI-E06 | created không email                        | 3 request SKIPPED, vẫn có log                                 |
| NOTI-E07 | created → NO_SHOW                          | bỏ nhắc còn chờ, không gửi email hủy                          |
| NOTI-E08 | created → completed v3                     | bỏ nhắc còn chờ, không gửi email khác                         |
| NOTI-E09 | created 30 phút trước giờ hẹn              | chỉ xác nhận; mốc nhắc đã qua thì không enqueue               |
| NOTI-E10 | tenant envelope ≠ payload                  | QUARANTINED `TENANT_MISMATCH`                                 |
| NOTI-E11 | cancelled với `reason` rỗng                | QUARANTINED `UNSUPPORTED_SCHEMA`                              |

`test/event-fixtures.test.cjs` kiểm fixture với JSON Schema, kiểm kết quả khai báo tuân theo luật inbox + aggregateVersion cao nhất, mốc nhắc = `startAt − 24h/1h` của đúng snapshot, không lập nhắc đã quá hạn, email hủy chỉ cho CANCELLED và mỗi mã quarantine đúng lỗi nó mô tả.

## Kiểm chứng

`pnpm --filter @spa/notification-service test` chạy config và fixture (Node test runner, `ajv` từ devDependencies root). Chưa có integration suite tự động; kết quả chạy tay migration/RLS/grant trên container dùng một lần được ghi trong PR #29.
