# Booking — nền tảng Sprint 1 (T-M4-D1, issue #22)

Phạm vi P0 của issue: FR-BOOK-01/02/03/04/06/07/11/12/13, FR-RES-03/04/05, liên quan FR-CUST-04. D1 chuẩn bị **quy tắc chọn chỗ, trạng thái lịch, authority chiếm chỗ, schema/CLI migration riêng service và dữ liệu mock** theo baseline 1.0.1 đã đóng băng. Runtime vẫn chỉ `/health` (mode `scaffold`); **chưa có** HTTP endpoint, use case giữ chỗ/đặt/đổi/hủy, guard JWT, idempotency store, outbox dispatcher hay màn hình — các phần đó thuộc các issue booking tiếp theo và dùng lại nền tảng dưới đây.

## Lớp mã

| Đường dẫn                                             | Nội dung                                                                                                                                                                                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/time.ts`                                  | Ngày nghiệp vụ Asia/Ho_Chi_Minh (UTC+07:00 cố định, không DST), lưới 15 phút, làm tròn thời lượng lên 15 phút (BR04/BR08), khoảng `[start,end)`                                                                                       |
| `src/domain/planning.ts`                              | Kiểu snapshot ngày đã publish (`CatalogPlanning`/`StaffPlanning`), kiểm đúng tenant/branch/ngày/revision; snapshot sai cấu trúc là lỗi phụ thuộc 503 (BR06/ADR04)                                                                     |
| `src/domain/planner.ts`                               | Quy tắc chọn chỗ BR08: 1..5 dịch vụ **khác nhau** nối tiếp, trọn giờ mở cửa, KTV đúng chuyên môn + một ca phủ trọn item + không bận ở bất kỳ branch nào, đủ **mọi** loại/số lượng tài nguyên AVAILABLE; `findSlots`/`planVisit`; BR13 |
| `src/domain/occupancy.ts`                             | Một authority cho hold **và** item: dòng còn chặn khi chưa nhả và chưa tới `expiresAt`; dựng dòng STAFF/RESOURCE từ phương án; thứ tự khóa tenant+ngày tăng dần                                                                       |
| `src/domain/hold.ts`                                  | TTL 10 phút (BR09); chỉ chủ hold consume/nhả, hold người khác trả 404; đã consume/nhả/hết hạn → 409 `SLOT_HOLD_EXPIRED` (BR10, IT04)                                                                                                  |
| `src/domain/appointment.ts`                           | State machine BR12, cửa sổ tự thao tác 2 giờ (BR11, đúng 2 giờ vẫn được), preview phí/hoàn 0, hủy theo nguyên nhân CUSTOMER/BRANCH (FR-BOOK-12), mã `APT-YYYYMMDD-NNNN`                                                               |
| `src/domain/customer.ts`, `model.ts`                  | Chuẩn hóa SĐT và phân loại tra cứu tên/SĐT tại quầy (ADR14); snapshot đọc của hold/lịch/lịch sử                                                                                                                                       |
| `src/application/ports.ts`                            | Port catalog/workforce/identity (lỗi theo contract), `Clock`, `OccupancyStore`/`OccupancyTransaction`                                                                                                                                 |
| `src/infrastructure/database/`                        | `config.ts`, `data-source.ts` (CLI), `migration-sql.ts`, migration, `entities/records.ts`, `occupancy-store.ts`                                                                                                                       |
| `src/infrastructure/dependencies/`                    | Map DTO generated của catalog/workforce/identity → domain; adapter HTTP sau này và mock dùng chung                                                                                                                                    |
| `src/infrastructure/mock/`                            | Fixture đúng schema contract + fake in-memory cho catalog/workforce/identity                                                                                                                                                          |
| `src/presentation/dtos.ts`                            | Domain → DTO booking theo whitelist: không có `serviceCommissionRate`/`staffCommissionRate`/SĐT; quầy tra cứu khách luôn `email: null`                                                                                                |
| `apps/web-{admin,client}/src/features/booking/api.ts` | Typed adapter theo generated OpenAPI, bọc `lib/http.ts`; mutation truyền `Idempotency-Key` của caller, check-in/no-show/check-out không có body                                                                                       |

Domain không import NestJS/TypeORM; application không import infrastructure/presentation (`pnpm check:boundaries`). Không import code service khác; chỉ dùng transport types `@spa/contracts/*`.

## Rà soát contract/baseline D1

Đối chiếu booking OpenAPI 1.0.1, `events.md`, baseline BR06–BR13/ADR14, `docs/02-architecture.md` §2–5 và `docs/04` mục 3–4. Không đổi contract trong PR này; các điểm cần owner contract xử lý được ghi rõ.

| #   | Quan sát                                                                                                                                                                                  | Xử lý trong D1                                                                                                                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | `HOLD_NOT_OWNED` có trong danh sách mã của `docs/contracts/README.md` nhưng booking OpenAPI không dùng; IT04 yêu cầu hold của chủ khác trả 404                                            | Trả 404 `NOT_FOUND` để không lộ hold tồn tại; không phát `HOLD_NOT_OWNED`. Đề nghị owner contract bỏ mã hoặc ghi rõ không dùng                          |
| B2  | `TENANT_SUSPENDED` có trong danh sách mã, identity trả 403; booking OpenAPI chỉ mô tả 403 `FORBIDDEN`/`CANCELLATION_WINDOW_CLOSED`                                                        | Port giữ `status` tenant live; use case tạo/đổi lịch sẽ trả 403 `TENANT_SUSPENDED` (cùng schema `Error`). Đề nghị bổ sung mô tả 403 vào booking OpenAPI |
| B3  | identity `AccessContext.tenant` khai `$ref` + `nullable`; theo OAS 3.0 thuộc tính cạnh `$ref` bị bỏ nên type sinh ra thiếu `null`, trong khi identity trả `null` cho CUSTOMER/SUPER_ADMIN | `contract-mappers.ts` dùng kiểu đã sửa cục bộ; đề nghị Member-1 đổi sang `allOf` + `nullable` rồi sinh lại types                                        |
| B4  | `no-show` không có body nhưng `appointment.cancelled.v1` bắt buộc `cause` + `reason`                                                                                                      | Cố định `cause=CUSTOMER`, `reason="Khách không đến"`, khớp fixture consumer notification (NOTI-E07)                                                     |
| B5  | `CancellationPreview.hoursUntilStart` không quy định làm tròn                                                                                                                             | Làm tròn xuống 2 chữ số: còn 1:59:59 → `1.99`, không hiển thị "2 giờ" khi đang bị chặn                                                                  |
| B6  | BR12 không nói rõ item có được đổi trước check-in                                                                                                                                         | Theo state machine và IT05: item chỉ đổi khi lịch `IN_PROGRESS`; KTV đổi item người khác nhận 404                                                       |
| B7  | Ví dụ contract: ID item của hold trùng ID item của lịch sau xác nhận                                                                                                                      | Hold cấp sẵn item ID trong `planned_items`; consume dùng lại làm `appointment_item.id`                                                                  |
| B8  | Đổi lịch "không thêm/bớt dịch vụ" (BR13) nhưng không nói về thứ tự                                                                                                                        | So sánh theo tập dịch vụ, cho đổi thứ tự; giữ `unitPrice`/`serviceCommissionRate` theo `serviceId`, `staffCommissionRate` lấy từ KTV mới                |

## Schema — DB2, migration `1794933404773-InitialBooking`

Theo mô hình booking ở `docs/02-architecture.md` §3 cùng cột chung §2; không đổi API/event, bundle vẫn 1.0.1.

| Bảng                         | Ràng buộc chính                                                                                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planning_snapshot`          | UNIQUE(tenant, branch, ngày); CHECK JSON khớp tenant/branch/ngày/revision; append-only (snapshot publish bất biến)                                                                                            |
| `slot_hold`                  | `expires_at ≤ created_at + 10 phút`, consume trước khi hết hạn; ngày VN của `start_at` = `local_date`; FK `(tenant, branch, ngày, catalog_revision, workforce_revision)` → snapshot đã dùng                   |
| `appointment`                | UNIQUE(tenant, code); `deposit_mode='NONE'`, `deposit_amount=0`; CANCELLED/NO_SHOW ⇔ có cause + lý do + người hủy; index (tenant, branch, start) và (customer, start)                                         |
| `appointment_item`           | FK cùng tenant; UNIQUE(tenant, appointment, service) — dịch vụ khác nhau; giá nguyên VNĐ, rate 0..1; index (tenant, staff, start)                                                                             |
| `appointment_item_resource`  | UNIQUE(tenant, item, resource); FK item cùng tenant                                                                                                                                                           |
| `occupancy`                  | Đúng một chủ (hold **hoặc** item); dòng hold bắt buộc có hạn, dòng item không; `EXCLUDE USING gist (tenant =, kind =, subject =, tstzrange [) &&) WHERE released_at IS NULL`; KTV chặn toàn tenant mọi branch |
| `appointment_status_history` | Append-only; chỉ các cạnh state machine; lý do bắt buộc khi đổi lịch/hủy/no-show                                                                                                                              |
| `idempotency_record`         | UNIQUE(actor, operation, key) như quy ước chung                                                                                                                                                               |
| `audit_log`                  | Append-only, RLS tenant, `actor_id = app.user_id` khi ghi                                                                                                                                                     |
| `outbox_event`               | UNIQUE(event_id) và (tenant, aggregate, version, type); đích chỉ `notification`/`workforce`/`payment`; `delivered ⊆ destinations`; index chờ giao                                                             |

- **RLS (FORCE)**: nhân sự theo `app.tenant_id` (branch/staff lọc thêm ở repository); khách theo `app.customer_id` chỉ đọc hold/lịch/item/tài nguyên của chính mình ở mọi spa, mọi ghi vẫn phải có tenant context. Outbox: ghi trong tenant context; chỉ context nội bộ `app.role=OUTBOX_DISPATCHER` (không phải role JWT) đọc mọi tenant và cập nhật cột giao nhận.
- **Grant `booking_app`**: REVOKE default grants của init rồi cấp tối thiểu. Không DELETE trừ `appointment_item_resource` (thay tài nguyên khi đổi lịch) và `idempotency_record`; UPDATE chỉ cột trạng thái/giờ (`appointment`, `appointment_item`), `consumed_at` (hold), `released_at` (occupancy), cột giao nhận (outbox). Giá, rate dịch vụ, thông tin khách, mã, thuế bất biến; snapshot, lịch sử, audit append-only.
- **Trigger** chặn chuyển trạng thái sai: terminal không mở lại, đổi giờ lịch chỉ khi CONFIRMED, đổi KTV/giờ item chỉ khi PENDING.

### Authority chiếm chỗ (BR09)

`OccupancyStore.transaction` đặt context bằng `set_config(..., true)`, rồi theo đúng thứ tự: `prepareDays(ngày)` lấy `pg_advisory_xact_lock` tenant+ngày tăng dần (đổi lịch khóa cả ngày cũ lẫn mới) và nhả occupancy của hold đã hết hạn trong các ngày đó → `blocking()` → domain planner → `insert()`. Store tự chặn ghi/nhả ngoài ngày đã khóa và chỉ cho `prepareDays` một lần mỗi giao dịch. Vi phạm EXCLUDE (lớp chặn cuối) được trả 409 `SLOT_TAKEN`. Giữ READ COMMITTED để mỗi câu lệnh sau khóa thấy dữ liệu mới nhất; dùng `now()` của giao dịch DB cho planner, TTL và bước nhả. Snapshot remote lấy trước giao dịch, không gọi HTTP khi đang giữ khóa. Hold hết hạn không chặn chỗ kể cả khi job dọn dẹp không chạy.

### Recovery

`down()` chỉ chạy khi **mọi** bảng booking còn rỗng (kiểm với `row_security=off` sau khi bỏ FORCE trong chính transaction migration, để RLS không che dòng). Có dữ liệu thì fail rõ; dùng forward-fix hoặc backup/restore theo ADR13. Không có backfill.

## Database CLI

Build trước khi dùng CLI. Đặt biến môi trường cho terminal hiện tại theo `docs/04-development-and-testing.md` (DB_HOST=localhost, DB_PORT=55432, DB_NAME=booking_db, DB_USER=booking_app, DB_PASSWORD runtime; DB_MIGRATION_USER/DB_MIGRATION_PASSWORD riêng cho migration, không commit/không in ra log), rồi từ root:

```bash
pnpm --filter @spa/booking-service db:sql      # xem SQL offline, không cần DB
pnpm --filter @spa/booking-service db:show
pnpm --filter @spa/booking-service db:migrate  # mode each, lock_timeout 5s, statement_timeout 60s
pnpm --filter @spa/booking-service db:show
```

`config.ts` chỉ cho `booking_db` hoặc `booking_*_test`, runtime bắt buộc `booking_app`, migration không được dùng role runtime; `synchronize=false`, `migrationsRun=false`, mode `each`, API không tự migrate. Migration yêu cầu extension `btree_gist` (init DB đã tạo). `db:revert` chỉ chạy theo recovery plan đã review. Booking không có seed: dữ liệu lịch phát sinh từ nghiệp vụ, master đến từ catalog/workforce/identity.

## Mock catalog/workforce/identity

`createMockDependencies(now)` dựng fake port từ fixture viết đúng shape OpenAPI của từng service (test kiểm bằng JSON Schema), ID theo docs/04 và seed catalog/identity: tenant A/B/C (C SUSPENDED, thuế 0.08, hủy 2 giờ), branch A1/A2/B1, massage `40…01` 60' 500.000đ (rate 0.05), chăm sóc da `40…02` 45' 300.000đ (rate null, cần phòng + máy), **phòng `60…01` dùng chung cho cả hai dịch vụ**, KTV Lan `50…01` (rate 0.1, ca A1 09:00–18:00), KTV điều động `50…02` (rate null, ca A1 09:00–13:00 và A2 13:30–18:00), hai hồ sơ khách cùng SĐT `0901234567`.

Lịch tương đối: D = hôm nay (VN) + 1 và D+1 mở 09:00–18:00; D+2 là ngày nghỉ đã publish (giờ mở `null`); D+3 chưa publish. Fake trả 409 `PLANNING_DAY_NOT_PUBLISHED`, 404 khi branch không thuộc tenant, 503 khi đặt `available=false`; snapshot bị đóng băng sâu; identity tra SĐT chính xác trả nhiều hồ sơ với `email: null`, walk-in idempotent theo key và luôn tạo hồ sơ mới. Đây là fixture test/dev, không phải route mock trong runtime; UI vẫn có thể chạy với `pnpm mock` (docs/05).

## Test vector theo tiêu chí nghiệm thu

| Tiêu chí                      | Kiểm chứng                                                                                                                                                                                                |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Một authority cho hold + lịch | integration: hold và item cùng bảng `occupancy` chặn lẫn nhau, KTV chặn cả branch khác, đúng một chủ mỗi dòng; vòng lẻ của race là khách giữ chỗ tranh với quầy đặt hộ                                    |
| 2 giờ                         | domain: đúng 2 giờ được, thiếu 1 ms / 1 phút bị chặn 403 `CANCELLATION_WINDOW_CLOSED`, cửa sổ lấy theo tenant; preview `hoursUntilStart`                                                                  |
| 10 phút                       | domain: còn chặn tới 9:59.999, hết hạn đúng 10:00; integration: hold hết hạn không chặn sau `prepareDays` dù không có job dọn, CHECK DB từ chối TTL > 10 phút                                             |
| Tranh chấp tài nguyên         | domain: KTV điều động còn rảnh nhưng phòng chung đã bị giữ → không có chỗ; integration: 100 cặp đồng thời (KTV+phòng, chỉ KTV, chỉ phòng) luôn đúng 1 thắng; EXCLUDE vẫn chặn khi bỏ qua lập lịch và khóa |
| Không chờ API thật            | Toàn bộ test chạy với fake/fixture và PostgreSQL dùng một lần; không cần catalog/workforce/identity chạy                                                                                                  |

## Kiểm chứng

- `pnpm --filter @spa/booking-service test` — domain, cấu hình DB, mock theo JSON Schema contract, DTO không lộ dữ liệu nội bộ (Node test runner, ajv/yaml từ devDependencies root như `scripts/check-contracts.mjs`).
- `pnpm --filter @spa/booking-service test:integration` — cần Docker; tạo PostgreSQL 16 dùng một lần, mô phỏng init role `booking_app` NOBYPASSRLS + migrator riêng không superuser, chạy CLI migrate → revert → migrate, so record với schema, kiểm grant/RLS/trigger/CHECK, race 100 cặp, hold hết hạn, outbox dispatcher và down bị chặn khi có dữ liệu; tự xóa container.
- Web: `pnpm --filter @spa/web-admin test`, `pnpm --filter @spa/web-client test` gồm test adapter booking (vitest đã có trong app).
