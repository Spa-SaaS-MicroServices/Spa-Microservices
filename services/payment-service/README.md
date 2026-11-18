# Payment — triển khai Sprint 1

Phạm vi P0: hóa đơn từ `appointment.completed.v1` và thu đủ một lần CASH/CARD tại quầy (BR16/BR17, F22, ADR03/05). Không VNPay, cọc, hoàn tiền hay SaaS billing.

## Trạng thái T-M5-D1 (issue #29)

Đã có: config/DataSource/CLI migration riêng, migration khởi tạo `1794896533968-InitialPayment` (DB2), hàm thuần `calculateInvoice` ở `src/domain/invoice.ts`, các port ở `src/application/ports.ts`, fixture event + danh mục case ở `test/fixtures/events/`. **Chưa có** consumer, repository, HTTP endpoint hay BullMQ worker: đó là T-M5-D2 (#30). Health vẫn là scaffold.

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

`pnpm --filter @spa/payment-service test` chạy config, phép tính hóa đơn và fixture (Node test runner, không thêm dependency). Test fixture dùng `ajv`/`ajv-formats` từ devDependencies root như `scripts/check-contracts.mjs`. Chưa có integration suite tự động trên Postgres; kết quả chạy tay migration/RLS/grant trên container dùng một lần được ghi trong PR #29.
