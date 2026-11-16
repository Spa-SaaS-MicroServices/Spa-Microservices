# Identity — triển khai Sprint 1

## Database CLI (issue #1)

Query nghiệp vụ thông thường dùng TypeORM Repository/QueryBuilder trong infrastructure; application chỉ biết port. SQL tham số hóa dành cho RLS/session context, khóa/aggregation đặc thù và migration khi cần. Không truyền entity TypeORM ra domain/application.

Build TypeScript trước khi dùng CLI. Runtime dùng `databaseOptions('runtime')`, migration CLI dùng DataSource riêng. Cả hai giữ `synchronize=false`, `migrationsRun=false`, mode `each`. Không chạy migration trong startup API.

Từ PowerShell tại root, cấu hình biến môi trường cho terminal hiện tại:

```powershell
$env:DB_HOST = 'localhost'
$env:DB_PORT = '55432'
$env:DB_NAME = 'identity_db'
$env:DB_USER = 'identity_app'
# DB_PASSWORD: runtime credential local theo docs/04-development-and-testing.md.
# DB_MIGRATION_USER/DB_MIGRATION_PASSWORD: credential migration riêng.
# Không commit hoặc in password ra log.
pnpm --filter @spa/identity-service db:show
```

Migration đầu tiên là `1794787200000-InitialIdentity` (DB2 khởi tạo schema identity). Xem SQL offline bằng `pnpm --filter @spa/identity-service db:sql`, review migration/grants rồi chạy `db:migrate` và `db:show`. Runtime không có migration credential và chỉ đọc history để kiểm tra startup; không gọi TypeORM showMigrations vì API đó có thể tạo history table.

Seed local: đặt `ALLOW_DEMO_SEED=true` rồi chạy `pnpm --filter @spa/identity-service db:seed`. Seed tạo hai tenant ACTIVE, tenant SUSPENDED, tám user thuộc sáu role và hai customer profile theo fixture trong docs/04; chạy lại không ghi đè tài khoản/profile cũ. Mật khẩu demo theo fixture, không dùng seed cho production. JWT_SECRET và INTERNAL_TOKEN khác nhau, mỗi chuỗi ít nhất32 ký tự; REDIS_HOST/PORT theo môi trường.

Sau migration/seed, chạy `pnpm --filter @spa/identity-service start`; nếu chạy host dùng port3101, Redis localhost56379. Trong Docker runtime đã có env riêng; migration/seed chạy từ terminal/job riêng trước khi start identity. Từ root, gọi trực tiếp `pnpm --filter @spa/identity-service db:migrate` và `pnpm --filter @spa/identity-service db:seed` với credential đúng service.

`db:revert` chỉ chạy theo recovery plan đã review. Down initial schema chỉ được thực hiện khi tất cả bảng nghiệp vụ còn rỗng; nếu đã có dữ liệu sẽ fail rõ để tránh xóa profile/token/audit. Khi đã có dữ liệu, dùng forward-fix hoặc backup/restore theo ADR13. Không có backfill tiền hoặc lịch sử trong migration này.

Tên migration `<epochMs13>-Description.ts`, class kết thúc bằng timestamp tương ứng. Test PostgreSQL chỉ dùng DB `identity_*_test` dùng bỏ được và runtime `identity_app`; cấm dùng DB service khác. Trước mỗi lần apply kiểm DB/pending/SQL và quy trình ADR13.

## Kiểm chứng

`pnpm --filter @spa/identity-service test` kiểm cấu hình. `pnpm test:integration` chạy tuần tự integration suites của mọi workspace package có khai báo script `test:integration`; hiện suite Identity tạo PostgreSQL16/Redis7 dùng bỏ được, chạy migration/seed/HTTP/RLS/concurrency/contract tests rồi dọn đúng container/network do lệnh tạo. Cần Docker đang chạy; không sử dụng volume demo.

`node scripts/test-identity-integration.mjs --serve` từ root giữ môi trường kiểm chứng: admin localhost13173, client13174, gateway13000; Ctrl+C dừng và dọn tài nguyên. Đây là công cụ local/test, không có endpoint fake trong identity runtime. Node22 image có thể kiểm bằng `node scripts/test-identity-integration.mjs --image spa-identity-sprint1-verify:local` sau khi build target `build` của docker/service.Dockerfile.

Các test dùng Node test runner có sẵn, không thêm dependency Jest/Vitest. Web có test transport/session tự động và kiểm chứng form qua trình duyệt; chưa có bộ component test Vitest riêng. Xem bằng chứng/giới hạn trong docs/sprint1-member1-progress.md. IT01/10 ở đây chỉ là phần identity; isolation giao dịch booking/payment và IT02–12 thuộc tích hợp owner tương ứng.
