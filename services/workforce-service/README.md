# Workforce

[#15](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/15) chuẩn bị schema, CLI, fixture UI và consumer mẫu với baseline 1.0.1. [#16](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/16) triển khai API nhân sự, ca làm, điều động và công bố lịch. Worker BullMQ và API hoa hồng thuộc [#17](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/17).

## API nhân sự và ca làm

| API                                                                          | Quyền và hành vi                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /staff`, `PUT /staff/{staffId}`, `PATCH /staff/{staffId}/active`   | TO quản lý tenant, BM quản lý hồ sơ chi nhánh gốc. Hồ sơ mới liên kết một tài khoản đã cấp qua `STAFF_LOOKUP` của Identity. RC xem hồ sơ đang hoạt động trong chi nhánh với `commissionRate=null`.                     |
| `GET/POST /work-shifts`, `PUT /work-shifts/{shiftId}`, `GET /me/work-shifts` | TO/BM xếp ca trong phạm vi quản lý. BM chi nhánh gốc có thể điều động sang chi nhánh đang hoạt động cùng tenant. ST xem ca của mình, kể cả ca điều động. Ca chồng trả `409 SHIFT_OVERLAP`.                             |
| `GET/POST /branches/{branchId}/planning-days`                                | TO hoặc BM của chi nhánh nhận công bố ngày. Snapshot chứa chuyên môn, rate và ca của nhân sự đang hoạt động tại chi nhánh. Sửa master ảnh hưởng ngày công bố sau.                                                      |
| `GET /internal/branches/{branchId}/planning-days/{date}?tenantId=...`        | Booking đọc snapshot bằng service token. Nếu có Bearer, Workforce xác minh live context và phạm vi actor. Lượt khách được kiểm tra chi nhánh công khai. Ngày hợp lệ chưa công bố trả `409 PLANNING_DAY_NOT_PUBLISHED`. |

Sửa ca khóa ID ca trước, rồi khóa tenant-ngày cũ và mới theo thứ tự. Tạo ca và công bố cũng dùng khóa tenant-ngày. Mọi thao tác ghi ca kiểm tra cả chi nhánh đã công bố lẫn snapshot chi nhánh khác chứa cùng KTV trong ngày. Ngày bị khóa trả `409 PLANNING_DAY_PUBLISHED`. Kết quả idempotency, thay đổi nghiệp vụ và audit được ghi cùng transaction. Kết quả cũ dùng lại trong 24 giờ. Các request trùng key đang giữ khóa trả `409 REQUEST_IN_PROGRESS`.

## Migration DB2

`1795233616353-InitialWorkforce` tạo bốn bảng nghiệp vụ theo [mô hình Workforce](../../docs/02-architecture.md#workforce-service) cùng inbox, dead letter, idempotency và audit. Tài khoản Identity, chi nhánh và dịch vụ Catalog dùng ID ngoại bộ. `staff_profile.id` khác `user_id`. Ca tham chiếu staff cùng tenant, nằm trong cùng ngày Việt Nam và có EXCLUDE theo tenant + staff + khoảng `[start,end)` trên mọi chi nhánh.

Snapshot được lưu một lần theo tenant, chi nhánh và ngày. DB kiểm các khóa trong JSON khớp với bản ghi. Runtime role chỉ có quyền đọc và thêm snapshot. Application kiểm tra chi nhánh gốc và quyền truy cập ca của KTV, kết hợp FORCE RLS với tenant context lấy từ xác thực.

`1795236294859-WorkforceIdempotencyExpiry` là DB2 vì thay đổi grant. Migration cấp quyền UPDATE hai cột `request_hash`, `expires_at` để tái sử dụng key đã hết hạn dưới actor RLS. Schema cột, dữ liệu và contract giữ nguyên. Sau khi dừng phiên bản #16, down migration này chỉ thu hồi hai quyền đã thêm. Initial migration #15 vẫn chỉ down được khi bảng trống.

Ghi chú cho Member-1 khi đồng bộ mô hình Workforce. Bổ sung grant idempotency và cách khóa tenant-ngày của use case tạo/sửa ca và publish. Không cần đổi version OpenAPI hoặc event.

## Chạy từ workspace

Với PostgreSQL local do Compose khởi tạo, đặt `DB_HOST=127.0.0.1`, `DB_PORT=55432`, `DB_NAME=workforce_db`. Đặt `DB_MIGRATION_USER` và `DB_MIGRATION_PASSWORD` riêng trong terminal hoặc job migration. Cấu hình runtime dùng `DB_USER=workforce_app` và credential tương ứng. DB bootstrap cần role `workforce_app` NOBYPASSRLS và extension `btree_gist`.

```powershell
pnpm --filter @spa/workforce-service db:sql
pnpm --filter @spa/workforce-service db:show
pnpm --filter @spa/workforce-service db:migrate
pnpm --filter @spa/workforce-service db:show
```

`db:sql` xem SQL offline. `db:migrate` dùng TypeORM để quản lý history và chạy transaction mode `each`. Kiểm tra khả năng rollback của từng migration theo [ADR13](../../CONTRIBUTING.md#thay-đổi-database-khi-triển-khai).

Runtime đọc `JWT_SECRET`, `INTERNAL_TOKEN`, `DB_*`, `IDENTITY_URL` và `CATALOG_URL`. URL mặc định trong Docker lần lượt là `http://identity-service:3101` và `http://catalog-service:3102`. Khi chạy bằng host, đặt URL theo địa chỉ adapter thực tế. Workforce yêu cầu JWT có issuer `spa-identity` và audience `spa-api` theo ADR09. Tại mốc #16, Identity trên `develop` chưa phát hai claim này. Member-1 cần đồng bộ token trước nghiệm thu API thật ở #20. Suite #16 dùng JWT mẫu đúng spec và HTTP doubles cho Identity/Catalog.

## Fixture và kiểm thử

- [Event mẫu](test/fixtures/item-completed.json) ghi nhận item DONE giá 500.000 ₫, rate KTV 10% và kỳ Việt Nam `2026-12`. Consumer mẫu nhận dữ liệu qua port ledger. Adapter #17 sẽ ghi inbox và dòng hoa hồng, nếu có, cùng transaction.
- [Mock dữ liệu UI](../../apps/web-admin/src/features/workforce/mock-data.ts) có hồ sơ KTV, ca điều động, ngày đã publish, hoa hồng và lỗi trùng ca. Các DTO dùng kiểu sinh từ OpenAPI.
- `pnpm --filter @spa/workforce-service test` kiểm cấu hình và consumer với fake ledger, không cần Booking, PostgreSQL hay Redis.
- `pnpm --filter @spa/workforce-service test:integration` khởi tạo PostgreSQL 16 dùng một lần. Suite kiểm fresh migration, upgrade có fixture, quyền runtime/RLS, JWT/live context, hồ sơ seeded, ca chồng liên chi nhánh, quyền BM chi nhánh gốc, race ghi ca với publish, snapshot bất biến và replay/expiry idempotency. Fixture chỉ ghi vào DB kiểm thử.
