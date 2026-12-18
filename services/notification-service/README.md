# Notification — triển khai Sprint 1

Phạm vi P0: email xác nhận/hủy/nhắc 24h/1h và nhật ký gửi (BR18, FR-BOOK-05, FR-NOTI-01/05), nhận event từ booking qua outbox → BullMQ → inbox. Không push/in-app/SMS.

## Email quản trị spa

Thông báo duyệt/từ chối hồ sơ, đình chỉ/mở lại và gia hạn có mẫu HTML màu xanh SpaSaaS, hướng dẫn bước tiếp theo, nút đăng nhập và phần văn bản dự phòng. Không tải ảnh/font từ bên ngoài. Thư duyệt không đưa ghi chú nội bộ của quản trị vào nội dung; các thông báo khác giữ nguyên lý do/chi tiết và hiển thị trạng thái bằng tiếng Việt. Không thay event, thời điểm gửi, database hoặc cơ chế retry. Đăng ký mới vẫn chỉ tạo hồ sơ chờ duyệt, chưa gửi email.

`ADMIN_PORTAL_URL` là URL cổng quản trị, mặc định `http://localhost:5173` cho demo local. Nút và liên kết văn bản trỏ tới `/login` trên cùng origin; chỉ nhận HTTP(S), không chứa username/password. Khi triển khai môi trường khác, truyền biến này vào process/container notification (chỉ thêm vào file env của Compose chưa đủ nếu chưa khai báo truyền biến vào container). Cấu hình không hợp lệ làm khởi tạo dispatcher thất bại thay vì gửi liên kết sai. Không đưa secret/token vào URL. `MAIL_MODE`/`PLATFORM_MAIL_MODE` vẫn điều khiển SMTP/log như trước. Thư đã gửi không tự gửi lại sau khi thay mẫu.

## Trạng thái

- **T-M5-D1 (#29):** config/DataSource/CLI migration, migration `1794896533968-InitialNotification` (DB2), port, fixture event + danh mục case.
- **T-M5-D3 (#31):** consumer, dispatcher, adapter mail, `GET /logs`. Health trả `mode: business`. UI nhật ký là #32.
- **T-M5-D7 (#35):** đối soát email trong ngày (mỗi lịch 1 xác nhận, chỉ lịch hủy có email hủy, nhắc của lịch đã xong/hủy đều SKIPPED), reliability, giới hạn và kịch bản demo email nằm ở `services/payment-service/README.md` mục Nghiệm thu ngày 7.
- **T-M5-D6 (#34):** IT08, SENT-sau-adapter và IT09 phía email chạy với booking thật trong `payment-service` `test:stack` (`MAIL_MODE=smtp` + SMTP giả); bảng kết quả ở `services/payment-service/README.md` mục Kiểm chứng.

## Luồng nghiệp vụ (T-M5-D3)

**Nhận event** (queue `spa.notification.events.v1`, jobId `notification-<eventId>`): `parseAppointmentEvent` kiểm 4 loại `created/rescheduled/cancelled/completed.v1` theo `events.md` §3 (test parity với ajv). Tenant/aggregate/version/status lệch → `dead_letter` ngay. Hợp lệ → một transaction `EVENT_WORKER`: inbox chặn trùng; projection chỉ cập nhật khi `aggregateVersion` cao hơn (thấp hơn → STALE, chỉ ghi inbox); nhắc lịch còn QUEUED của version cũ → SKIPPED `SUPERSEDED`; thêm email theo `planEmails`:

- created: xác nhận ngay + nhắc 24h/1h còn ở tương lai (so với thời điểm xử lý).
- rescheduled: nhắc mới, không gửi lại xác nhận. cancelled: email hủy (NO_SHOW thì không). completed: không email.
- Không có email → request SKIPPED `NO_RECIPIENT`, vẫn có log.

**Gửi** (`EmailDispatcher`, mặc định mỗi 5s, `NOTIFICATION_DISPATCH_INTERVAL_MS`): DB là nguồn sự thật, mất Redis không mất nhắc lịch. `EMAIL_DISPATCHER` chỉ đọc request tới hạn; mỗi request được claim trong transaction tenant riêng (`FOR UPDATE SKIP LOCKED`, nhiều instance không gửi trùng), chuyển SENDING với lease 5 phút. Ngay trước khi gửi kiểm lại projection: nhắc của version cũ/lịch không còn CONFIRMED → `SUPERSEDED`; nhắc tới hạn khi lịch đã bắt đầu (sau sự cố) → `EXPIRED`. Kết quả:

| Kết quả adapter                         | Trạng thái                                              | Log                                                                    |
| --------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------- |
| ACCEPTED                                | SENT                                                    | SENT + `sent_at` (MAIL_MODE=log ghi `LOG_MODE`, không phải email thật) |
| REJECTED 4xx / không kết nối được       | QUEUED, thử lại sau 1, 2, 4, 8 phút; quá 5 lần → FAILED | FAILED                                                                 |
| REJECTED 5xx (vĩnh viễn)                | FAILED ngay                                             | FAILED                                                                 |
| UNKNOWN (timeout, socket đóng sau DATA) | FAILED, **không tự gửi lại**                            | UNKNOWN                                                                |
| Crash giữa chừng (lease hết hạn)        | FAILED `LEASE_EXPIRED`, không gửi lại                   | UNKNOWN                                                                |

At-least-once theo kiến trúc §3: `Message-ID` cố định theo request giúp nhà cung cấp lọc trùng nhưng không đảm bảo. nodemailer báo cả timeout sau DATA lẫn đóng socket sau DATA bằng `command: CONN`/`ECONNECTION`, nên chỉ mã SMTP ≥400 hoặc lỗi trước khi kết nối (`ECONNREFUSED`, DNS, xác thực, TLS) mới được coi là chắc chắn chưa gửi.

**`GET /logs`** (contract đã cho `recipient` null, PR #49): SA xem toàn nền tảng, TO trong tenant, BM chỉ branch mình (yêu cầu branch khác → 403), vai trò khác → 403. Xác thực giống payment (JWT HS256 + live access-context).

Biến môi trường: `MAIL_MODE` (`log` mặc định | `smtp`), `SMTP_HOST/PORT/SECURE/USER/PASSWORD`, `MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME`, `MAIL_MESSAGE_ID_DOMAIN`, `JWT_SECRET`, `INTERNAL_TOKEN`, `IDENTITY_URL`, `DB_*`, `REDIS_*`.

## Rà soát contract D1

Đối chiếu `docs/contracts/notification-service.openapi.yaml` 1.0.1, `events.md` §1–3, BR18 và `docs/02-architecture.md` §3.

| #   | Kết quả                                                                                                                                                                                                                                                        | Xử lý                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| N1  | **Lệch contract:** schema `Notification.recipient` là bắt buộc, `format: email`, không nullable. Nhưng BR18 và `email_request.recipient` cho phép null với khách vãng lai không email (status SKIPPED). Dòng SKIPPED đó không serialize hợp lệ qua `GET /logs` | Đã xử lý: PR contract #49 đổi `recipient` sang nullable (chờ Member-1 review); `/logs` cài theo contract mới |
| N2  | `Notification.status` không có `SENDING` trong khi state DB có `SENDING` (lease worker)                                                                                                                                                                        | Đề xuất API trả `SENDING` như `QUEUED`; không đổi contract                                                   |
| N3  | `appointment.cancelled.v1` bắt buộc `cause`/`reason` cả với NO_SHOW                                                                                                                                                                                            | Fixture NO_SHOW dùng `cause: CUSTOMER`, `reason` "Khách không đến"; consumer không gửi email hủy cho NO_SHOW |
| N4  | Không có endpoint ghi HTTP trong P0                                                                                                                                                                                                                            | Không tạo `idempotency_record`/`audit_log` (kiến trúc §2: chỉ service có write)                              |
| N5  | `dead_letter` có ở `events.md` §2 nhưng không có trong bảng dữ liệu kiến trúc                                                                                                                                                                                  | Migration tạo theo `events.md`; nhờ Member-1 bổ sung model docs                                              |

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

- `pnpm --filter @spa/notification-service test`: unit (Node test runner, `ajv` từ devDependencies root) gồm config, fixture, `planEmails`, template, parser, dispatcher, phạm vi `/logs` và phân loại SMTP với server giả cục bộ.
- `pnpm --filter @spa/notification-service test:integration` (cần Docker): `test/run-integration.mjs` dựng PostgreSQL 16 + Redis 7 dùng một lần **cho từng suite**; helper dùng chung ở `test/support.cjs`.
  - `integration.test.cjs` (#31): 11 case NOTI-E trên DB với role `notification_app`, dispatcher (gửi đúng mốc, 3 dispatcher song song gửi 1 lần, nhắc cũ/quá giờ bị chặn, UNKNOWN/REJECTED/5xx/lease), BullMQ worker, `/logs` theo contract và vai trò.
  - `recovery.test.cjs` (T-M5-D5, #33), DB `notification_recovery_test`:
    - **Migration**: DB mới up → chạy lại không đổi gì → down khi rỗng → up lại; khi đã có dữ liệu `down` bị từ chối và dữ liệu giữ nguyên. Notification mới có một migration nên "upgrade" chính là chạy lại trên DB đã có schema.
    - **Role runtime**: không SUPER/BYPASSRLS; không DDL, không tắt RLS, không sửa `recipient`/`template`/`due_at`/`tenant_id`, không sửa log, không DELETE/TRUNCATE, không ghi `typeorm_migrations`.
    - **RLS**: thiếu context → 0 dòng; TO/BM chỉ thấy tenant/branch mình, RC không thấy; `EMAIL_DISPATCHER` chỉ đọc được request QUEUED/SENDING và không ghi được gì; worker không ghi inbox cho tenant khác; SENT không quay lại QUEUED được; `/logs` của TO không lộ tenant khác kể cả khi đoán `appointmentId`.
    - **IT08** qua BullMQ + SMTP giả: cancelled v3 → created v1 → rescheduled v2 cho `APPLIED, STALE, STALE`, chỉ có email hủy; SMTP tắt → `SMTP_CONNECT_FAILED`, retry sau 1 phút, SMTP bật lại → SENT đúng 1 lần (log FAILED rồi SENT); đúng thứ tự created v1 → SMTP tắt → rescheduled v2: nhắc v1 thành `SUPERSEDED`, đi qua mọi mốc nhắc cũ/mới thì SMTP chỉ nhận xác nhận + nhắc 24h/1h của v2, mỗi thư một lần; SMTP tắt hẳn → 5 lần thử theo 1/2/4/8 phút rồi FAILED, bật lại không gửi lại; timeout sau DATA → UNKNOWN, server đã nhận thư nhưng không gửi lại.
    - **Sự cố**: lỗi giữa transaction consumer → rollback cả inbox/projection, BullMQ retry áp dụng 1 lần; event lỗi mãi → `dead_letter` `PROCESSING_FAILED`, re-drive áp dụng 1 lần, lần 2 `DUPLICATE`; **Redis bị pause 3s** → job hẹn giờ tới hạn trong lúc đó không được nhận (worker thật sự bị chặn) trong khi dispatcher vẫn gửi email đã có trong DB; Redis về → worker nhận job đó, inbox chặn job giao lại. Sự cố được mô phỏng bằng trigger tiêm lỗi và pause container, chưa kill tiến trình giữa chừng.
  - Không có seed cho notification: email chỉ sinh từ event thật. Dữ liệu demo dựng qua API bằng `services/payment-service/test/demo-prepare.mjs` (#35).
