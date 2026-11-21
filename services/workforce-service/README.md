# Workforce

[#15](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/15) chuẩn bị schema, CLI, fixture UI và consumer mẫu với baseline 1.0.1. [#16](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/16) triển khai API nhân sự, ca làm, điều động và công bố lịch. [#17](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/17) bổ sung worker BullMQ và API hoa hồng.

## API nhân sự và ca làm

| API                                                                          | Quyền và hành vi                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /staff`, `PUT /staff/{staffId}`, `PATCH /staff/{staffId}/active`   | TO quản lý tenant, BM quản lý hồ sơ chi nhánh gốc. Hồ sơ mới liên kết một tài khoản đã cấp qua `STAFF_LOOKUP` của Identity. RC xem hồ sơ đang hoạt động trong chi nhánh với `commissionRate=null`.                     |
| `GET/POST /work-shifts`, `PUT /work-shifts/{shiftId}`, `GET /me/work-shifts` | TO/BM xếp ca trong phạm vi quản lý. BM chi nhánh gốc có thể điều động sang chi nhánh đang hoạt động cùng tenant. ST xem ca của mình, kể cả ca điều động. Ca chồng trả `409 SHIFT_OVERLAP`.                             |
| `GET/POST /branches/{branchId}/planning-days`                                | TO hoặc BM của chi nhánh nhận công bố ngày. Snapshot chứa chuyên môn, rate và ca của nhân sự đang hoạt động tại chi nhánh. Sửa master ảnh hưởng ngày công bố sau.                                                      |
| `GET /internal/branches/{branchId}/planning-days/{date}?tenantId=...`        | Booking đọc snapshot bằng service token. Nếu có Bearer, Workforce xác minh live context và phạm vi actor. Lượt khách được kiểm tra chi nhánh công khai. Ngày hợp lệ chưa công bố trả `409 PLANNING_DAY_NOT_PUBLISHED`. |

Sửa ca khóa ID ca trước, rồi khóa tenant-ngày cũ và mới theo thứ tự. Tạo ca và công bố cũng dùng khóa tenant-ngày. Mọi thao tác ghi ca kiểm tra cả chi nhánh đã công bố lẫn snapshot chi nhánh khác chứa cùng KTV trong ngày. Ngày bị khóa trả `409 PLANNING_DAY_PUBLISHED`. Kết quả idempotency, thay đổi nghiệp vụ và audit được ghi cùng transaction. Kết quả cũ dùng lại trong 24 giờ. Các request trùng key đang giữ khóa trả `409 REQUEST_IN_PROGRESS`.

## Hoa hồng

Worker đọc `appointment.item-completed.v1` từ queue `spa.workforce.events.v1`. Inbox và dòng hoa hồng gốc cùng transaction. Inbox chống trùng cả event ID lẫn item ID, kể cả khi rate KTV là 0 và item chỉ ghi inbox. Rate KTV được ưu tiên kể cả 0. Khi rate KTV là null, dùng rate dịch vụ. Số tiền lấy từ snapshot và làm tròn VNĐ. Kỳ hoa hồng lấy từ `completedAt` theo giờ Việt Nam.

| API                                                            | Quyền và hành vi                                                                                                                   |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `GET /branches/{branchId}/commissions?payPeriod=YYYY-MM`       | TO xem trong tenant, BM xem chi nhánh ghi nhận hoa hồng.                                                                           |
| `GET /me/commissions?payPeriod=YYYY-MM`                        | KTV xem bản ghi của chính mình ở cả chi nhánh gốc và chi nhánh được điều động.                                                     |
| `POST /branches/{branchId}/commissions/{recordId}/adjustments` | TO hoặc BM đúng chi nhánh ghi dòng giảm. Khóa theo ID dòng gốc rồi kiểm số dư, vượt số dư trả `409 COMMISSION_ADJUSTMENT_EXCEEDS`. |
| `POST /branches/{branchId}/commissions/{recordId}/reversal`    | Hoàn điều chỉnh bằng một dòng bù dương. Hoàn thêm lần nữa trả `409 COMMISSION_ADJUSTMENT_ALREADY_REVERSED`.                        |

Hai thao tác điều chỉnh và hoàn điều chỉnh dùng chung khóa giao dịch theo dòng gốc. Dòng gốc và lịch sử chỉ ghi thêm. Audit ghi người thao tác, lý do và thời điểm. Mọi thao tác HTTP ghi sử dụng `Idempotency-Key`.

Payload sai schema hoặc KTV sai tenant được đưa vào dead letter và job ở trạng thái failed. Lỗi xử lý được retry tối đa 5 lần. Với schema lạ, dead letter chỉ lưu metadata để tránh giữ trường ngoài contract. Người vận hành được chỉ định có thể replay từ envelope gốc đã xác minh, giữ nguyên event ID và ghi audit người chạy.

```powershell
pnpm --filter @spa/workforce-service events:replay --file original-event.json --actor-id <uuid> --reason "<lý do>"
```

## Migration DB2

`1795233616353-InitialWorkforce` tạo bốn bảng nghiệp vụ theo [mô hình Workforce](../../docs/02-architecture.md#workforce-service) cùng inbox, dead letter, idempotency và audit. Tài khoản Identity, chi nhánh và dịch vụ Catalog dùng ID ngoại bộ. `staff_profile.id` khác `user_id`. Ca tham chiếu staff cùng tenant, nằm trong cùng ngày Việt Nam và có EXCLUDE theo tenant + staff + khoảng `[start,end)` trên mọi chi nhánh.

Snapshot được lưu một lần theo tenant, chi nhánh và ngày. DB kiểm các khóa trong JSON khớp với bản ghi. Runtime role chỉ có quyền đọc và thêm snapshot. Application kiểm tra chi nhánh gốc và quyền truy cập ca của KTV, kết hợp FORCE RLS với tenant context lấy từ xác thực.

`1795236294859-WorkforceIdempotencyExpiry` là DB2 vì thay đổi grant. Migration cấp quyền UPDATE hai cột `request_hash`, `expires_at` để tái sử dụng key đã hết hạn dưới actor RLS. Schema cột, dữ liệu và contract giữ nguyên. Sau khi dừng phiên bản #16, down migration này chỉ thu hồi hai quyền đã thêm. Initial migration #15 vẫn chỉ down được khi bảng trống.

`1795237295486-WorkforceCompletionInbox` là DB2 vì thêm khóa duy nhất theo item và FK cùng tenant tới hồ sơ KTV. Hai cột mới nullable để giữ các bản ghi inbox cũ. Migration giữ nguyên dữ liệu cũ và version contract. Down chỉ chạy trước khi worker ghi item vào hai cột mới. Khi đã có dữ liệu, dùng forward-fix hoặc restore đã review để giữ khả năng chống ghi hoa hồng lặp.

Ghi chú cho Member-1 khi đồng bộ mô hình Workforce. Bổ sung grant idempotency, hai cột inbox cùng constraint, cách khóa tenant-ngày khi tạo/sửa ca và publish, cùng khóa theo dòng hoa hồng gốc khi điều chỉnh. Version OpenAPI và event giữ nguyên.

## Chạy từ workspace

Với PostgreSQL local do Compose khởi tạo, đặt `DB_HOST=127.0.0.1`, `DB_PORT=55432`, `DB_NAME=workforce_db`. Đặt `DB_MIGRATION_USER` và `DB_MIGRATION_PASSWORD` riêng trong terminal hoặc job migration. Cấu hình runtime dùng `DB_USER=workforce_app` và credential tương ứng. DB bootstrap cần role `workforce_app` NOBYPASSRLS và extension `btree_gist`.

```powershell
pnpm --filter @spa/workforce-service db:sql
pnpm --filter @spa/workforce-service db:show
pnpm --filter @spa/workforce-service db:migrate
pnpm --filter @spa/workforce-service db:show
```

`db:sql` xem SQL offline. `db:migrate` dùng TypeORM để quản lý history và chạy transaction mode `each`. Kiểm tra khả năng rollback của từng migration theo [ADR13](../../CONTRIBUTING.md#thay-đổi-database-khi-triển-khai).

Runtime đọc `JWT_SECRET`, `INTERNAL_TOKEN`, `DB_*`, `REDIS_HOST`, `REDIS_PORT`, `IDENTITY_URL` và `CATALOG_URL`. URL mặc định trong Docker lần lượt là `http://identity-service:3101` và `http://catalog-service:3102`. Khi chạy bằng host, đặt URL theo địa chỉ adapter thực tế. Workforce yêu cầu JWT có issuer `spa-identity` và audience `spa-api` theo ADR09. Identity tại commit gốc `d1f7798` chưa phát hai claim này. Member-1 cần đồng bộ token trước nghiệm thu API thật ở #20. Suite dùng JWT mẫu đúng spec và HTTP doubles cho Identity/Catalog.

## Fixture và kiểm thử

- [Event mẫu](test/fixtures/item-completed.json) ghi nhận item DONE giá 500.000 ₫, rate KTV 10% và kỳ Việt Nam `2026-12`.
- [Fixture UI](../../apps/web-admin/src/features/workforce/mock-data.ts) minh họa hồ sơ KTV, ca điều động, ngày công bố và hoa hồng. Các DTO dùng kiểu sinh từ OpenAPI.
- `pnpm --filter @spa/workforce-service test` kiểm cấu hình và consumer với fake ledger, không cần Booking, PostgreSQL hay Redis.
- `pnpm --filter @spa/workforce-service test:integration` khởi tạo PostgreSQL 16 và Redis 7 dùng một lần. Suite kiểm các ca DB, API và worker trong bảng dưới.
- `pnpm --filter @spa/web-admin test src/features/workforce/pages.test.tsx` chạy các màn #18 qua registry và mô phỏng phản hồi HTTP tại transport chung. Lịch của KTV dùng adapter Booking cho danh sách item và cập nhật trạng thái. Danh mục chi nhánh, dịch vụ lấy từ Catalog.
- `pnpm test` chạy cả kiểm tra gateway chặn đường dẫn `/internal` và các test theo package.

| Ca #19 | Bằng chứng kiểm thử                                                                                                                                                                                                                                                       |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IT03   | Hai ca chồng thời gian tại hai chi nhánh chỉ có một thao tác thành công. Ca kề nhau hợp lệ. BM gốc điều động được KTV, BM nhận bị chặn sửa. Công bố và ghi ca được tuần tự hóa.                                                                                           |
| IT07   | Item giá 500.000 ₫, tỷ lệ KTV 10% tạo đúng một dòng 50.000 ₫ qua BullMQ, kể cả giao lại với ID mới. Rate KTV 0 được ưu tiên. Rate null dùng tỷ lệ dịch vụ từ snapshot. Kỳ tính theo `completedAt` ở Việt Nam. Dòng giảm 10.000 ₫ và dòng hoàn 10.000 ₫ bảo toàn dòng gốc. |
| IT10   | Workforce xác thực JWT và quyền tenant, chi nhánh, KTV. RLS ngăn đọc/ghi chéo tenant và runtime role bị PostgreSQL từ chối khi kết nối sang DB kiểm thử khác. Suite gateway kiểm chặn `/internal`.                                                                        |
| ADR13  | Kiểm migration fresh, chạy lại sau rollback trên DB trống và nâng cấp từ fixture có inbox cũ. Seed fixture hai lần vẫn giữ đúng một hồ sơ mỗi KTV. Kiểm grant runtime, dòng lịch sử bất biến và từ chối down khi có dữ liệu cần bảo toàn.                                 |

Phạm vi #18 và #19 chỉ thêm UI và bằng chứng hồi quy, không phát sinh migration DB2/DB3.

## Smoke xuyên dịch vụ #20

Chạy [booking-smoke.mjs](test/booking-smoke.mjs) trên một stack mới dùng một lần gồm Gateway, Identity, Catalog, Workforce, Booking, PostgreSQL và Redis. Dùng migration role riêng và seed demo của Identity/Catalog. Fixture cần ngày mai theo giờ Việt Nam đã được Catalog công bố, dịch vụ massage 500.000 ₫ và hồ sơ Workforce của KTV demo chưa được tạo.

| Biến môi trường                 | Giá trị                                 |
| ------------------------------- | --------------------------------------- |
| `WORKFORCE_SMOKE_GATEWAY`       | URL HTTP loopback của Gateway test      |
| `WORKFORCE_SMOKE_REDIS_PORT`    | Cổng loopback của Redis test cùng stack |
| `WORKFORCE_SMOKE_OWNER_TOKEN`   | Access token tài khoản TO tenant A      |
| `WORKFORCE_SMOKE_COUNTER_TOKEN` | Access token tài khoản lễ tân A1        |
| `WORKFORCE_SMOKE_STAFF_TOKEN`   | Access token tài khoản KTV Lan A1       |

```powershell
node services/workforce-service/test/booking-smoke.mjs
```

Smoke tạo hồ sơ và ca từ tài khoản seed, kiểm Booking trả 409 khi thiếu snapshot Workforce, rồi tìm được slot sau công bố. Sửa tỷ lệ hồ sơ từ 10% lên 20% sau công bố. Lễ tân đặt lịch và check-in, KTV hoàn tất item qua API cá nhân. Worker ghi đúng một dòng hoa hồng 50.000 ₫ theo snapshot 10%, kỳ tính theo `completedAt` tại Việt Nam. Phát lại envelope Booking với job ID khác và chờ worker xử lý, dòng gốc giữ nguyên. Gateway trả 404 cho route snapshot nội bộ.

Stack cô lập dùng Workforce và Booking từ `develop` sau PR #62, Catalog từ PR #58 tại `b98a2da` và Identity thật. Identity hiện trên `develop` phát token thiếu `iss` và `aud`, nên Workforce trả 401. Lần kiểm tra bản sửa ADR09 chỉ thêm `issuer: 'spa-identity'` và `audience: 'spa-api'` vào `JwtTokens.sign` trong image Docker tạm. Token login gọi được Workforce với HTTP 200, và smoke pass cả ba tiêu chí bằng token do Identity phát qua refresh.

Sau khi owner tích hợp chuỗi Catalog #46 → #57 → #58 và thay đổi phát JWT vào `develop`, chạy lại smoke trên stack dựng từ `develop` để nghiệm thu #20.

## Nghiệm thu Workforce ngày 7

Xem [báo cáo W2-M3](REPORT.md) để đối chiếu yêu cầu P0, bằng chứng kiểm thử, concurrency/audit và công thức Payment.

Chạy trên stack dùng một lần như smoke #20, thêm Payment đã migrate và biến `WORKFORCE_SMOKE_MANAGER_TOKEN` là access token của BM A1. Catalog seed cần có A1 và A2. Mỗi lượt bắt đầu từ DB mới vì script ghi dữ liệu nghiệp vụ qua API.

```powershell
node services/workforce-service/test/booking-smoke.mjs --acceptance
```

- IT03 và IT10. BM A1 điều động KTV sang A2 từ 13:30 đến 18:00 sau ca A1 từ 09:00 đến 13:00 theo giờ Việt Nam. Ca chồng bị từ chối với `SHIFT_OVERLAP`. KTV thấy cả hai ca. Sau khi A1 công bố, sửa ca A2 của cùng KTV bị từ chối với `PLANNING_DAY_PUBLISHED`. Suite PostgreSQL kiểm thêm race hai ca chỉ một ca thắng, RLS và quyền runtime.
- IT07 và F21. Item DONE giá 500.000 ₫ dùng tỷ lệ KTV 10% từ snapshot để ghi 50.000 ₫. Replay giữ nguyên dòng gốc. Dòng giảm 10.000 ₫ đưa số dư xuống 40.000 ₫. Dòng hoàn đưa số dư về 50.000 ₫. Lần hoàn thứ hai trả 409. Suite PostgreSQL kiểm thêm ghi song song và audit của thao tác hoàn.
- F22 đối soát với Payment. Sau checkout, Payment tạo một hóa đơn với subtotal 500.000 ₫, VAT 40.000 ₫ theo tỷ lệ 8%, cọc 0 ₫ và số phải trả 540.000 ₫. Script đọc số tiền qua API Payment và xác nhận checkout giữ nguyên dòng hoa hồng ghi từ DONE.

Dòng JSON cuối nối ID hai ca, lịch hẹn, item, event DONE, request ID, dòng gốc, dòng giảm, dòng hoàn, hóa đơn và kỳ hoa hồng. Dùng `completedRequestId` tìm bản ghi audit tạo hoa hồng, dùng các ID dòng giảm và hoàn tìm audit điều chỉnh. Đối chiếu công thức với [BR14–BR16 của baseline](../../docs/01-business-baseline.md#5-quy-tắc-nghiệp-vụ-được-giữ-hoặc-điều-chỉnh) và [test tính hóa đơn của Payment](../payment-service/test/invoice-calculation.test.cjs).

Smoke ngày 7 đã pass trên stack cô lập dùng Catalog PR #58, bản thử Identity ADR09 và Payment từ `develop`. Phần nghiệm thu trên `develop` tiếp tục theo điều kiện của #20.
