# Workforce · Nền tảng ngày 1

[#15](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/15) chuẩn bị schema, CLI, fixture UI và consumer mẫu với baseline 1.0.1. API nghiệp vụ và worker BullMQ được nối ở [#16](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/16) và [#17](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/17). Runtime ngày 1 phục vụ liveness.

## Migration DB2

`1795233616353-InitialWorkforce` tạo bốn bảng nghiệp vụ theo [mô hình Workforce](../../docs/02-architecture.md#workforce-service) cùng inbox, dead letter, idempotency và audit. Tài khoản Identity, chi nhánh và dịch vụ Catalog dùng ID ngoại bộ. `staff_profile.id` khác `user_id`. Ca tham chiếu staff cùng tenant, nằm trong cùng ngày Việt Nam và có EXCLUDE theo tenant + staff + khoảng `[start,end)` trên mọi chi nhánh.

Snapshot được lưu một lần theo tenant, chi nhánh và ngày. DB kiểm các khóa trong JSON khớp với bản ghi. Runtime role chỉ có quyền đọc và thêm snapshot. Khi nối use case publish và sửa ca, hai thao tác dùng cùng khóa giao dịch tenant-ngày. Khi sửa hoặc chuyển ca, kiểm tra ngày cũ và mới cùng các snapshot chứa KTV trước khi ghi. Kiểm tra quyền theo chi nhánh gốc và ownership tại use case, kết hợp FORCE RLS với tenant context lấy từ xác thực server. Worker dùng context của event đã được kiểm tra.

Ghi chú mô hình cho Member-1 khi review DB2. Schema bổ sung CHECK tách hai ID của KTV, CHECK khóa JSON snapshot và CHECK phân loại dòng hoa hồng gốc, điều chỉnh âm, hoàn điều chỉnh dương. RLS lọc tenant, vai trò và dữ liệu của chính KTV. Quyền runtime bảo vệ khóa hồ sơ và các bảng lịch sử chỉ ghi thêm. Điều chỉnh ở #17 sẽ khóa dòng gốc, kiểm số còn lại và kiểm dòng bị hoàn trước khi thêm dòng bù.

## Chạy từ workspace

Với PostgreSQL local do Compose khởi tạo, đặt `DB_HOST=127.0.0.1`, `DB_PORT=55432`, `DB_NAME=workforce_db`. Đặt `DB_MIGRATION_USER` và `DB_MIGRATION_PASSWORD` riêng trong terminal hoặc job migration. Cấu hình runtime dùng `DB_USER=workforce_app` và credential tương ứng. DB bootstrap cần role `workforce_app` NOBYPASSRLS và extension `btree_gist`.

```powershell
pnpm --filter @spa/workforce-service db:sql
pnpm --filter @spa/workforce-service db:show
pnpm --filter @spa/workforce-service db:migrate
pnpm --filter @spa/workforce-service db:show
```

`db:sql` xem SQL offline. `db:migrate` dùng TypeORM để quản lý history và chạy transaction mode `each`. `db:revert` chỉ dùng trước khi có write. Migration kiểm toàn bộ bảng dưới khóa trước khi cho phép down. Khi đã có dữ liệu, áp dụng forward-fix hoặc restore theo kế hoạch review [ADR13](../../CONTRIBUTING.md#thay-đổi-database-khi-triển-khai).

## Fixture và kiểm thử

- [Event mẫu](test/fixtures/item-completed.json) ghi nhận item DONE giá 500.000 ₫, rate KTV 10% và kỳ Việt Nam `2026-12`. Consumer mẫu nhận dữ liệu qua port ledger. Adapter #17 sẽ ghi inbox và dòng hoa hồng, nếu có, cùng transaction.
- [Mock dữ liệu UI](../../apps/web-admin/src/features/workforce/mock-data.ts) có hồ sơ KTV, ca điều động, ngày đã publish, hoa hồng và lỗi trùng ca. Các DTO dùng kiểu sinh từ OpenAPI.
- `pnpm --filter @spa/workforce-service test` kiểm cấu hình và consumer với fake ledger, không cần Booking, PostgreSQL hay Redis.
- `pnpm --filter @spa/workforce-service test:integration` khởi tạo PostgreSQL 16 dùng một lần. Suite kiểm fresh migration, rollback DB trống, role runtime/RLS, ca chồng liên chi nhánh, snapshot bất biến và ledger append-only. Fixture của suite chỉ ghi vào DB kiểm thử.
