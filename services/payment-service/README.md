# Payment — triển khai Sprint 1

Phạm vi P0: hóa đơn từ `appointment.completed.v1` và thu đủ một lần CASH/CARD tại quầy (BR16/BR17, F22, ADR03/05). Không VNPay, cọc, hoàn tiền hay SaaS billing.

## Trạng thái

- **T-M5-D1 (#29):** config/DataSource/CLI migration, migration `1794896533968-InitialPayment` (DB2), `calculateInvoice`, port, fixture event + danh mục case.
- **T-M5-D2 (#30):** consumer `appointment.completed.v1` + BullMQ worker, 5 endpoint của contract, xác thực JWT + live access-context, thu tiền idempotent. Health trả `mode: business`. UI là #32; kịch bản mất Redis/replay outbox là #33/#34.
- **T-M5-D6 (#34):** tích hợp stack thật booking → payment/notification (`test:stack`), xem mục Kiểm chứng.

## Luồng nghiệp vụ (T-M5-D2)

**Tạo hóa đơn (ADR05, eventual):** booking outbox → queue `spa.payment.events.v1` (jobId `payment-<eventId>`, producer đặt `attempts: 5` + backoff mũ) → `InvoiceConsumer`:

1. `parseCompletedEvent` kiểm envelope đúng JSON Schema `events.md` §3 (viết tay vì ajv chỉ là devDependency root; `test/completed-event.test.cjs` giữ parity với ajv). Sai schema → `dead_letter` `UNSUPPORTED_SCHEMA`; không có eventId hợp lệ → job failed `UnrecoverableError`, không ghi DB.
2. Tenant envelope ≠ payload → `TENANT_MISMATCH` (dead letter không gắn tenant); `aggregateId` ≠ appointment → `AGGREGATE_MISMATCH`; status khác COMPLETED → `INVALID_APPOINTMENT_STATE`; lỗi `calculateInvoice` → mã `INVOICE_*` tương ứng. Các lỗi này quarantine ngay, không retry.
3. Một transaction với context `EVENT_WORKER`: insert `inbox_event` (trùng eventId → bỏ qua), so với hóa đơn sẵn có của lịch (snapshot y hệt → bỏ qua; khác → `INVOICE_CONFLICT`, không sửa hóa đơn cũ), nếu chưa có thì insert hóa đơn + dòng. Tổng 0 đ tạo PAID ngay. Hai event cùng lịch chạy đồng thời: thua UNIQUE thì chạy lại một lần.
4. Lỗi bất ngờ (DB/Redis) được ném lại để BullMQ retry; lần cuối ghi `PROCESSING_FAILED` rồi giữ job failed.

**HTTP** (qua gateway `/api/payment`, path service không có prefix):

| Endpoint                                                 | Ai                   | Ghi chú                                                                    |
| -------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------- |
| `GET /branches/{b}/invoices?appointmentId&page&pageSize` | BM/RC của branch `b` | Chưa có hóa đơn → `items: []` (FE poll)                                    |
| `GET /branches/{b}/invoices/{id}`                        | BM/RC của branch `b` | Ngoài scope → 404                                                          |
| `POST /branches/{b}/invoices/{id}/payments`              | BM/RC của branch `b` | Body chỉ `{method: CASH\|CARD}`; `Idempotency-Key` 8..128; 201 Transaction |
| `GET /me/invoices`                                       | CUSTOMER             | Lọc theo `customerId` từ identity, không theo SĐT (ADR14)                  |
| `GET /branches/{b}/transactions?from&to`                 | BM/RC của branch `b` | `from/to` là ngày VN, đổi sang khoảng UTC `[from 00:00+07, to+1 00:00+07)` |

Sai vai trò/branch → 403 `FORBIDDEN`; tham số query lạ → 400. Thu tiền: idempotency (advisory lock + `idempotency_record`, TTL 24h) → `SELECT … FOR UPDATE` hóa đơn → đã PAID thì 409 `INVOICE_ALREADY_PAID` → insert giao dịch với `amount = amount_due` của DB → PAID → `audit_log`, tất cả trong một transaction. Cùng key: trả lại đúng response; khác body: 409 `IDEMPOTENCY_CONFLICT`; đang xử lý: 409 `REQUEST_IN_PROGRESS`. Tenant `SUSPENDED` không được thu tiền.

**Xác thực:** kiểm JWT HS256 tại chỗ (header `alg` cố định, chữ ký timing-safe, `exp`, `sub = id`, role hợp lệ) rồi gọi `IDENTITY_URL/internal/access-context/{sub}` với `X-Internal-Token` + Bearer gốc (timeout 3s, retry GET một lần). Claim lệch context (branch/role/tokenVersion) → 401; identity lỗi/timeout → 503. Token identity hiện không có `iss`/`aud` dù kiến trúc có ghi; payment chưa ép hai claim này để không từ chối token thật.

Biến môi trường: `JWT_SECRET`, `INTERNAL_TOKEN` (≥32 ký tự, khác nhau), `IDENTITY_URL` (mặc định `http://identity-service:3101`), `DB_*`, `REDIS_HOST/PORT`. API không tự migrate; khởi động sẽ fail nếu còn migration chưa áp hoặc role runtime có SUPERUSER/BYPASSRLS.

## Rà soát contract D1

Đối chiếu `docs/contracts/payment-service.openapi.yaml` 1.0.1, `events.md` §2–3, baseline BR16/BR17 và `docs/02-architecture.md` §3.

| #   | Kết quả                                                                                                                                                                                                                                                                | Xử lý                                                                     |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| P1  | **Không lẫn SaaS billing/VNPay/cọc**: 6 operation chỉ là invoice/settle/me/transactions/health; `purpose` chỉ `INVOICE_SETTLEMENT`; `depositApplied` enum `[0]`; `PaymentInput` chỉ có `method` CASH/CARD, `additionalProperties:false` → client không gửi được amount | Đạt AC                                                                    |
| P2  | `settleInvoice` chỉ liệt kê 409 `INVOICE_ALREADY_PAID`; README contract quy định thêm `IDEMPOTENCY_CONFLICT`/`REQUEST_IN_PROGRESS` cũng là 409 cùng schema `Error`                                                                                                     | Không chặn; test #30 phải phủ cả 3 mã                                     |
| P3  | `Invoice.subtotal/total` tối đa 999.999.999 trong khi 5 dịch vụ × đơn giá tối đa có thể vượt                                                                                                                                                                           | Domain từ chối `INVOICE_AMOUNT_OUT_OF_RANGE` (quarantine), không cắt tiền |
| P4  | Ví dụ check-out trong `events.md` có `aggregateVersion=4` nhưng `appointment.version=1` và nhiều UUID trùng nhau                                                                                                                                                       | `events.md` ghi rõ là minh họa; fixture dùng ID riêng và version khớp     |
| P5  | `dead_letter` có ở `events.md` §2 nhưng không có trong bảng dữ liệu `docs/02-architecture.md` §3                                                                                                                                                                       | Migration tạo theo `events.md`; nhờ Member-1 bổ sung model docs           |

## Schema (migration DB2)

`invoice`, `invoice_item`, `payment_transaction`, `inbox_event`, `dead_letter`, `idempotency_record`, `audit_log` theo `docs/02-architecture.md` §2–3. Bất biến tiền nằm ở DB, không chỉ ở code:

- `tax_amount = round(subtotal * tax_rate)`, `total = subtotal + tax_amount ≤ 999.999.999`, `deposit_applied = 0`, `amount_due = total - deposit_applied`, tiền là số nguyên VNĐ.
- `UNIQUE(tenant_id, appointment_id)`: một hóa đơn mỗi lịch hẹn. `UNIQUE(tenant_id, invoice_id, purpose)`: một settlement. `amount > 0`: không có transaction 0 đ. `PAID ⇔ paid_at IS NOT NULL`.
- Settlement khớp hóa đơn bằng FK `(tenant_id, invoice_id, branch_id, customer_id, amount) → invoice(…, amount_due)`: không thu thiếu/thừa, không ghi sai branch/customer.
- Chuyển trạng thái chỉ UNPAID → PAID (policy `invoice_settle`), PAID là trạng thái cuối. Trigger `invoice_paid_requires_settlement` chặn đặt PAID khi chưa có giao dịch (trừ hóa đơn 0 đ). Worker chỉ được tạo hóa đơn PAID khi `total = 0` (BR17).
- Runtime `payment_app` chỉ được `UPDATE(status, paid_at, updated_at, version)` trên `invoice`; `invoice_item`, `payment_transaction`, `inbox_event`, `dead_letter`, `audit_log` là append-only (REVOKE cả quyền default của `postgres-init.sh`).
- FORCE RLS theo session context `SET LOCAL`: `app.role` (`BRANCH_MANAGER`/`RECEPTIONIST`/`CUSTOMER`/`EVENT_WORKER`), `app.tenant_id`, `app.branch_id`, `app.customer_id`, `app.user_id`. BM/RC chỉ thấy và thu tiền hóa đơn của branch mình; khách chỉ thấy hóa đơn mình; `EVENT_WORKER` là context nội bộ của consumer completed. Settlement bắt buộc `actor_id = app.user_id`. Repository vẫn lọc branch/customer rõ ràng, RLS là lớp phòng thủ thứ hai.
- Đã biết, chấp nhận ở D1: DB không ép `sum(line_total) = subtotal` hay chặn thêm item muộn; consumer #30 phải ghi hóa đơn + item trong cùng một transaction.

`down()` chỉ chạy khi mọi bảng rỗng (kiểm với `row_security = off` để không bị RLS che), có dữ liệu thì fail rõ; khi đã có dữ liệu dùng forward-fix hoặc restore theo ADR13.

## Database CLI

Build trước khi dùng CLI. Từ PowerShell tại root, credential theo `docs/04-development-and-testing.md`, không commit/in password:

```powershell
$env:DB_HOST = 'localhost'; $env:DB_PORT = '55432'; $env:DB_NAME = 'payment_db'
$env:DB_USER = 'payment_app'   # DB_PASSWORD: runtime local
# DB_MIGRATION_USER / DB_MIGRATION_PASSWORD: credential migration riêng (spa_admin local)
pnpm --filter @spa/payment-service db:sql      # xem SQL offline, không cần DB
pnpm --filter @spa/payment-service db:show
pnpm --filter @spa/payment-service db:migrate
```

`config.ts` chỉ cho `payment_db` hoặc `payment_*_test`, runtime bắt buộc `payment_app`, migration không được dùng role runtime. `synchronize=false`, `migrationsRun=false`, mode `each`; API không tự migrate. `db:revert` chỉ theo recovery plan đã review.

## Danh mục case event (`test/fixtures/events/cases.json`)

Fixture dùng ID seed chung (tenant/branch/customer/service/staff theo docs/04) và tiền tố `75000000-` cho appointment/item/event của suite payment.

| Case    | Giao lần lượt                    | Kết quả mong đợi                                   |
| ------- | -------------------------------- | -------------------------------------------------- |
| PAY-E01 | completed 500.000                | APPLIED, hóa đơn 500.000 + 40.000 = 540.000 UNPAID |
| PAY-E02 | cùng eventId hai lần             | APPLIED, DUPLICATE; vẫn một hóa đơn                |
| PAY-E03 | eventId mới, snapshot y hệt      | APPLIED, DUPLICATE; vẫn một hóa đơn                |
| PAY-E04 | eventId mới, cùng lịch, giá khác | APPLIED, QUARANTINED `INVOICE_CONFLICT`            |
| PAY-E05 | tổng 0 đ                         | APPLIED, PAID ngay, không transaction              |
| PAY-E06 | 1 DONE + 1 CANCELLED             | chỉ dòng DONE, 540.000                             |
| PAY-E07 | 2 DONE 500.000 + 300.000         | 800.000 + 64.000 = 864.000                         |
| PAY-E08 | tenant envelope ≠ payload        | QUARANTINED `TENANT_MISMATCH`                      |
| PAY-E09 | status khác COMPLETED            | QUARANTINED `INVALID_APPOINTMENT_STATE`            |
| PAY-E10 | không item DONE                  | QUARANTINED `INVOICE_NO_DONE_ITEM`                 |
| PAY-E11 | `schemaVersion: 2`               | QUARANTINED `UNSUPPORTED_SCHEMA`                   |

`test/event-fixtures.test.cjs` kiểm fixture với JSON Schema trong `events.md`, kiểm số tiền mong đợi bằng `calculateInvoice` và kiểm mỗi mã quarantine đúng là lỗi nó mô tả. Consumer #30 dùng lại chính bộ case này với fake `InvoiceLedger` và với Postgres thật.

## Kiểm chứng

- `pnpm --filter @spa/payment-service test`: unit (Node test runner, không thêm dependency) gồm config, phép tính hóa đơn, fixture, parity parser–ajv, consumer với ledger in-memory cho 11 case PAY-E, JWT/identity client với HTTP stub, phân quyền và khoảng ngày của `PaymentService`. Test dùng `ajv`/`ajv-formats`/`yaml` từ devDependencies root như `scripts/check-contracts.mjs`.
- `pnpm --filter @spa/payment-service test:integration` (cần Docker; root `pnpm test:integration` và CI tự gọi): `test/run-integration.mjs` dựng PostgreSQL 16 + Redis 7 dùng một lần rồi chạy `test/integration.test.cjs` với role runtime `payment_app` NOBYPASSRLS và identity giả có response đúng schema `AccessContext`. Phủ 11 case PAY-E trên DB thật, event đồng thời, BullMQ worker (hóa đơn ≤5s, quarantine, job không eventId), 5 endpoint validate theo OpenAPI, cách ly tenant/branch/khách, xác thực fail-closed/503, **10 request thu tiền đồng thời khác key → đúng 1 lần 201**, cùng key song song → một giao dịch, replay/`IDEMPOTENCY_CONFLICT`, hóa đơn 0 đ 409, lịch sử theo ngày VN. Container được xóa khi kết thúc.
- **Recovery (T-M5-D5, #33)**: cùng lệnh trên chạy thêm `test/recovery.test.cjs` trên cặp container riêng (DB `payment_recovery_test`); helper dùng chung nằm ở `test/support.cjs`.
  - **Migration**: DB mới up → chạy lại không đổi gì → down khi rỗng → up lại; khi đã có dữ liệu `down` bị từ chối và dữ liệu giữ nguyên. Payment mới có một migration nên "upgrade" chính là chạy lại trên DB đã có schema.
  - **Role runtime**: không SUPER/BYPASSRLS; không DDL, không tắt RLS, không sửa số tiền/tenant/ledger, không DELETE/TRUNCATE, không ghi `typeorm_migrations`.
  - **RLS**: thiếu context → 0 dòng; RC chỉ thấy branch mình; tenant khác/khách khác bị chặn; không settle được hóa đơn tenant khác; worker không ghi inbox cho tenant khác; `row_security = off` bị từ chối.
  - **IT06** qua BullMQ + HTTP: 2 thu ngân khác key và cùng key song song → 1 giao dịch 540.000 đ, `paidAt` có; replay key thắng trả lại đúng response; key thua 409; giao lại event → `DUPLICATE`.
  - **IT12**: hóa đơn 0 đ PAID không giao dịch; completed mâu thuẫn đến **sau khi đã thu** → `INVOICE_CONFLICT`, hóa đơn/dòng/giao dịch giữ nguyên.
  - **Sự cố**: lỗi giữa transaction consumer (trigger tiêm lỗi) → rollback cả inbox, BullMQ retry áp dụng đúng 1 lần; event lỗi mãi → `dead_letter` `PROCESSING_FAILED` sau lần cuối, re-drive thủ công áp dụng 1 lần, lần 2 `DUPLICATE`; lỗi giữa transaction thu tiền → 503, không giao dịch, không kẹt idempotency `PENDING`, thử lại cùng key → 201; **Redis bị pause 3s** → job hẹn giờ tới hạn trong lúc đó không được xử lý (chứng minh worker thật sự bị chặn), `/health` và thu tiền vẫn chạy vì chỉ dùng PostgreSQL; Redis về → worker xử lý job đó, inbox chặn job giao lại. Sự cố được mô phỏng bằng trigger tiêm lỗi và pause container, chưa kill tiến trình giữa chừng.
  - Không có seed cho payment (dữ liệu demo thuộc #35).
- **Tích hợp stack thật (T-M5-D6, #34)**: `pnpm --filter @spa/payment-service test:stack` (cần Docker; build toàn workspace). `test/run-stack.mjs` chạy identity, catalog, workforce, booking, payment, notification từ build/migration/seed của từng service trên PostgreSQL/Redis dùng một lần (`docker/postgres-init.sh`, role `*_app`), notification ở `MAIL_MODE=smtp` trỏ vào SMTP giả cục bộ (`notification-service/test/support.cjs`), harness mở API loopback để test bật/tắt SMTP. Không có mock/fixture event: mọi sự kiện đi từ outbox booking qua BullMQ. `test/stack.test.cjs` chạy tuần tự:

  | Kịch bản         | Chuỗi                                                                                                                                | Kết quả (2026-12-10)                                                                                                                                                                                                                         |
  | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Chuẩn bị         | Đăng nhập JWT thật TO/BM/RC/CU; tạo 2 KTV, ca D/D+3/D+4, publish workforce + catalog                                                 | Đạt                                                                                                                                                                                                                                          |
  | IT06             | Khách giữ chỗ + xác nhận → RC check-in → item IN_PROGRESS/DONE → check-out 202 → hóa đơn → thu CASH, lặp cùng key, thu CARD khác key | Hóa đơn sau **0,3–1,1 s** (đo ở 6 lần chạy, ≤5 s); 500.000 + VAT 40.000 = 540.000; cùng key trả lại đúng giao dịch; khác key 409 `INVOICE_ALREADY_PAID`; DB: 1 hóa đơn, 1 giao dịch, `paidAt` có                                             |
  | IT08             | Xác nhận → đổi lịch D+3 → D+4 → tắt SMTP → hủy → bật SMTP                                                                            | Xác nhận SENT (SMTP nhận 1 thư); đổi lịch: nhắc 24h/1h cũ SKIPPED, nhắc mới QUEUED, không xác nhận mới; hủy: lần 1 `SMTP_CONNECT_FAILED`, retry sau ~60 s SENT (log FAILED#1 → SENT#2); mọi nhắc SKIPPED                                     |
  | SENT sau adapter | SMTP nhận DATA nhưng không trả lời                                                                                                   | Email FAILED, log `UNKNOWN` không `sent_at`, không gửi lại; toàn bộ log SENT có `sent_at` và không vượt số thư SMTP nhận                                                                                                                     |
  | IT09             | Pause Redis → hoàn thành lịch (booking vẫn commit) → chờ → unpause                                                                   | Trong lúc mất Redis: `appointment.completed.v1` nằm trong outbox chưa giao, chưa có hóa đơn; Redis về: outbox giao hết, đúng 1 hóa đơn 540.000, 1 bản ghi hoa hồng, projection notification COMPLETED, xác nhận vẫn 1 thư, không dead letter |

  Độ ổn định: lần chạy thứ 2 từng đỏ ở IT08 vì đếm tổng số thư SMTP (email IT06 đến muộn); đã chuyển sang đối chiếu theo `Message-ID`, sau đó các lần chạy liên tiếp đều xanh.

  Giới hạn: tổng thời gian ~100 s, phần lớn là chờ retry SMTP 60 s và timeout socket 20 s theo cấu hình thật (không rút ngắn). Kịch bản sai thứ tự event của IT08 không tái tạo được qua booking thật (outbox giao theo thứ tự) nên vẫn chứng minh bằng `notification-service/test/recovery.test.cjs`. Mất Redis được mô phỏng bằng `docker pause`, chưa kill tiến trình. IT09 do Member-1 điều phối; suite này chỉ phủ phần tiền/email/hoa hồng. Test đọc DB bằng superuser chỉ để đếm, không ghi. Mỗi email được đối chiếu với thư SMTP nhận theo `Message-ID` (`<email_request.id@…>`), không theo tổng số thư, vì email của kịch bản trước có thể đến muộn.
