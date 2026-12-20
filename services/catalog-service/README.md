# Catalog — nền tảng Sprint 1 (T-M2-D1, issue #8)

Phạm vi P0: FR-BRANCH-01/03, FR-RES-01/02/06, FR-SVC-01 (+ đọc công khai FR-SVC-04/05 và planning snapshot cho FR-BOOK-02). Không có API P1 (giá theo chi nhánh/tương lai, bản đồ, upload Cloudinary). Runtime chạy chế độ business từ issue #9: API master catalog (bên dưới). Publish/internal/public từ issue #10.

## Lớp mã

- `src/domain/catalog.ts` — TypeScript thuần: validation BR04/BR05 (giờ từng thứ, ngày nghỉ, thời lượng, giá nguyên VNĐ, rate 4 chữ số), requirements 1..20, quy đổi ngày/giờ Asia/Ho_Chi_Minh (offset cố định +07:00) và `buildCatalogPlanning` tạo snapshot bất biến đúng schema `CatalogPlanning`.
- `src/infrastructure/database/` — `config.ts` (runtime `catalog_app` / migration credential riêng), `data-source.ts` (CLI), `entities/records.ts`, migration, `planning-source.ts` (đọc master trong transaction rồi gọi domain builder), `seed.ts`.

## Mapping dữ liệu (DB2 — schema khởi tạo `1794873600000-InitialCatalog`)

| Bảng                           | Ràng buộc chính                                                                                                       |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `branch`                       | `opening_hours`/`holidays` jsonb (validate ở domain), lat/lng range, `is_active` (ẩn thay xóa)                        |
| `service_category`             | UNIQUE(tenant_id, lower(name))                                                                                        |
| `service`                      | FK (tenant_id, category_id); duration 1..600; commission_rate numeric(5,4) 0..1                                       |
| `service_price`                | amount nguyên 0..999999999; EXCLUDE gist không chồng `[effective_from, effective_to)` theo service; một kỳ mở/service |
| `resource_type`                | UNIQUE(tenant_id, lower(name))                                                                                        |
| `resource`                     | FK (tenant_id, branch_id), (tenant_id, type_id); status AVAILABLE/MAINTENANCE, không IN_USE                           |
| `service_resource_requirement` | UNIQUE(tenant_id, service_id, resource_type_id); quantity 1..20                                                       |
| `catalog_planning_day`         | UNIQUE(tenant_id, branch_id, local_date); CHECK snapshot.tenantId/branchId/date/revision khớp cột                     |
| `idempotency_record`           | UNIQUE(actor_id, operation, key) như quy ước chung                                                                    |
| `audit_log`                    | append-only, RLS theo tenant, WITH CHECK actor = `app.user_id`                                                        |

Mọi bảng tenant: `tenant_id NOT NULL`, ENABLE + FORCE RLS, policy `tenant_id = app_current_tenant()` (`SET LOCAL app.tenant_id`), khóa UNIQUE(tenant_id, id) để FK composite cùng tenant. Grants runtime: không DELETE master (ẩn bằng `is_active`); `service_price` chỉ INSERT + UPDATE cột `effective_to`; `catalog_planning_day` và `audit_log` chỉ SELECT/INSERT; DELETE chỉ trên `service_resource_requirement` (PUT thay toàn bộ định mức). Migration REVOKE các default privileges rộng mà init cấp cho `catalog_app`.

Recovery: `down()` chỉ chạy khi mọi bảng còn rỗng (lossless trước khi có dữ liệu); có dữ liệu thì fail rõ, dùng forward-fix/restore theo ADR13.

## API master catalog (issue #9, T-M2-D2)

`/branches`, `/service-categories`, `/resource-types`, `/services`, `/services/{id}/resource-requirements`, `/resources` (+ `/active`, `/status`) đúng OpenAPI catalog. Mỗi request protected: verify JWT HS256 (`JWT_SECRET`) rồi đối chiếu live `identity /internal/access-context/{sub}?purpose=AUTHORIZATION` (`IDENTITY_URL`, `INTERNAL_TOKEN`, timeout 3s, không cache quyền). RBAC: TO CRUD master tenant; BM sửa branch mình, CRUD resource branch mình, đặt requirements, xem master; RC xem dịch vụ và tài nguyên branch mình; ngoài scope → 404, vai trò khác → 403. Tenant SUSPENDED: đọc được, ghi → 403 `TENANT_SUSPENDED`. Mọi mutation bắt buộc `Idempotency-Key` (8..128, unique actor+operation+key, 24h, cùng transaction) và ghi `audit_log`. Đổi `basePrice` đóng kỳ giá cũ và mở kỳ mới tại thời điểm sửa; snapshot đã publish không đổi. Startup kiểm runtime role không superuser/bypass RLS và không còn migration pending (API không tự migrate).

## Publish, internal và public (issue #10, T-M2-D3)

- `POST /branches/{id}/planning-days` (TO, BM branch mình): ngày có thật và ≥ hôm nay (VN); transaction REPEATABLE READ + advisory lock tenant/branch/ngày; đọc master trong một snapshot rồi INSERT; ngày đã có → 409 `PLANNING_DAY_PUBLISHED` (unique là lớp cuối khi publish song song). Replay cùng key trả 201 cũ. Không có API sửa/xóa snapshot (ADR04). `GET` cùng path liệt kê theo `from..to`.
- `GET /internal/branches/{id}/planning-days/{date}?tenantId=` (X-Internal-Token, cho booking): trả snapshot `CatalogPlanning` bất biến; chưa publish → 409 `PLANNING_DAY_NOT_PUBLISHED`; branch ngoài tenant → 404. Ngày nghỉ có openAt/closeAt=null.
- `GET /internal/branches/{id}?tenantId=` (token + JWT TO/BM, cho workforce): tenantId phải bằng tenant JWT; BM đọc được branch nhận điều động cùng tenant; trả cả `isActive` để workforce chặn branch ẩn.
- `GET /public/tenants/{tenantId}/branches|services|services/{id}`: resolve tenant qua `identity /internal/tenants/{id}` (chỉ tenant public directory); chỉ branch/dịch vụ active (nhóm dịch vụ ẩn thì dịch vụ ẩn theo); `basePrice` hiện tại; không trả `commissionRate`. FR-BRANCH-02 (bản đồ) và FR-BRANCH-04 (gần nhất) là P1, contract không có endpoint nên không triển khai.

## Chặn trùng tên và liên kết vào dữ liệu đã ẩn (migration `1797760327266-UniqueCatalogNames`)

DB2 theo ADR13, không đổi shape API/event (409 đã có trong contract cho mọi thao tác liên quan):

| Quy tắc                                                                                         | Lỗi                           |
| ----------------------------------------------------------------------------------------------- | ----------------------------- |
| Tên tài nguyên duy nhất trong một chi nhánh, không phân biệt hoa thường, kể cả tài nguyên đã ẩn | 409 `CONFLICT` (unique index) |
| Tên dịch vụ duy nhất trong một spa, kể cả dịch vụ đã ẩn (cùng quy ước nhóm/loại)                | 409 `CONFLICT` (unique index) |
| Không thêm/chuyển tài nguyên vào chi nhánh đã ẩn                                                | 409 `BRANCH_INACTIVE`         |
| Không dùng loại tài nguyên đã ẩn cho tài nguyên mới hoặc dòng định mức mới                      | 409 `RESOURCE_TYPE_INACTIVE`  |
| Không chuyển dịch vụ vào nhóm đã ẩn                                                             | 409 `CATEGORY_INACTIVE`       |

Giữ nguyên liên kết cũ thì vẫn sửa được (ví dụ đổi tên tài nguyên thuộc loại vừa bị ẩn). Kiểm tra ẩn khóa dòng chi nhánh/loại/nhóm (`FOR UPDATE`) để không chạy song song với thao tác ẩn. ID thuộc tenant khác vẫn trả 404 trước mọi kiểm tra khác. Tên tự do không được đối chiếu với loại (máy không thể biết "Ghế" không phải phòng); UI gợi ý tên theo loại để giảm nhập sai và cảnh báo khi định mức vượt số tài nguyên sẵn sàng ở chi nhánh đang hoạt động.

Upgrade: migration dừng với thông báo rõ nếu dữ liệu cũ đã trùng tên, không tự đổi tên. Owner đổi tên qua API/UI rồi chạy lại. Kiểm tra trước: `SELECT branch_id, lower(name), count(*) FROM resource GROUP BY 1,2 HAVING count(*) > 1` (và tương tự `service` theo tenant). Recovery: `down()` chỉ bỏ hai index, lossless kể cả khi đã có dữ liệu. Bằng chứng: `integration` (migrate/revert hai bước, dừng khi trùng rồi chạy lại sau khi xử lý), `http` (trùng tên, 6 request đồng thời chỉ 1 thành công, liên kết vào dữ liệu ẩn).

## Lệnh

Từ root, sau khi đặt biến môi trường cho terminal hiện tại (DB_HOST=localhost, DB_PORT=55432, DB_NAME=catalog_db, DB_USER=catalog_app, DB_PASSWORD theo docs/04; DB_MIGRATION_USER/DB_MIGRATION_PASSWORD riêng, không commit/không in ra log):

```bash
pnpm --filter @spa/catalog-service db:sql      # xem SQL offline, không cần DB
pnpm --filter @spa/catalog-service db:show
pnpm --filter @spa/catalog-service db:migrate  # mode each, lock_timeout 5s, statement_timeout 60s
ALLOW_DEMO_SEED=true pnpm --filter @spa/catalog-service db:seed
pnpm --filter @spa/catalog-service db:show
```

Seed (idempotent, chỉ INSERT … ON CONFLICT DO NOTHING) theo fixture docs/04: branch A1/A2 (tenant A), B1 (tenant B); dịch vụ massage `40…01` 60 phút 500.000đ, chăm sóc da `40…02` 45 phút 300.000đ (+ một dịch vụ tenant B cho kiểm thử cô lập); resource room `60…01` dùng chung cho cả hai dịch vụ tenant A, device `60…02`, phòng A2 `60…03`, phòng B1 `60…04`. Mở 09:00–18:00 mọi ngày, nghỉ D+2, publish catalog cho D=today(VN)+1 và D+1. Chạy lại ngày khác chỉ publish thêm ngày mới, không sửa snapshot/master đã có. Các giá trị helper: category `41…`, giá `42…`, resource type `61…`, requirement `62…`; commission rate dịch vụ 0.05 cho massage, null cho chăm sóc da (lựa chọn fixture để có cả hai nhánh BR14).

## Kiểm chứng

- `pnpm --filter @spa/catalog-service test` — unit domain (giờ/nghỉ/giá/requirements/snapshot) và cấu hình DB.
- `pnpm --filter @spa/catalog-service test:integration` — cần Docker; chạy `integration.test.cjs` (schema) rồi `http.test.cjs` và `planning.test.cjs` (HTTP thật với identity giả, JWT ký thật: RBAC/scope, idempotency, validation, lịch sử giá, requirements, suspended, audit; publish song song một row, IT02 giá đổi sau publish, internal/public); tạo PostgreSQL 16 dùng bỏ được, mô phỏng init role `catalog_app` NOBYPASSRLS, chạy CLI migrate→revert→migrate, seed hai lần, kiểm RLS bằng runtime role, FK chéo tenant, EXCLUDE giá, append-only grants và down bị chặn khi có dữ liệu; tự xóa container.

## Bằng chứng kiểm thử cách ly và hợp đồng (issue #12, T-M2-D5)

`test:integration` chạy bốn suite tuần tự trên PostgreSQL 16 dùng bỏ được: `integration` (schema/RLS/grants), `http` (master), `planning` (publish/internal/public), `contract` (hợp đồng + IT10).

| Yêu cầu                    | Bằng chứng (test)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IT02 catalog               | `planning`: đổi giá sau publish → snapshot ngày đã publish y nguyên, ngày publish sau dùng giá mới; ngày nghỉ openAt/closeAt null; publish song song 1 row                                                                                                                                                                                                                                                                                                                                                                                                                |
| IT10 catalog               | `contract`: CU/ST/RC/BM/TO tenant A gọi 22 thao tác (PUT/PATCH/POST/GET mọi tài nguyên + lọc `branchId`) với ID tenant B → 403/404; internal branch/snapshot với tenant A → 404 trong khi cùng snapshot trả 200 cho tenant B; checksum dữ liệu tenant B (8 bảng + audit + idempotency) không đổi; list hai tenant không giao nhau. `integration`: chạy `docker/postgres-init.sh` thật, `catalog_app` không connect được identity/booking/payment DB. Phần "/internal qua gateway → 404" do test gateway (`scripts/scaffold.test.mjs`, Member-1) kiểm, không lặp lại ở đây |
| Snapshot đủ cho booking    | `contract`: snapshot internal khớp schema `CatalogPlanning`; định mức 2 loại (2 phòng + 1 máy) vào snapshot và chi nhánh có đủ tài nguyên AVAILABLE theo số lượng. Đối chiếu thêm (ngoài repo test): mapper `catalogPlanningFromContract` của booking nhận và round-trip không mất dữ liệu snapshot fixture                                                                                                                                                                                                                                                               |
| Response đúng contract     | `contract`: từng case có status mong đợi rồi mới kiểm body theo JSON Schema OpenAPI — 200/201 cho mọi endpoint đã cài (list, tạo, PUT, PATCH active/status, requirements, publish, internal, public) và lỗi 400/401/403/404/409/503; validator báo lỗi với keyword không hỗ trợ, có kiểm `multipleOf`, `uri`, UUID, date-time UTC                                                                                                                                                                                                                                         |
| Migration fresh / recovery | `integration`: CLI migrate → revert (DB rỗng, lossless) → migrate bằng migration role NOSUPERUSER NOBYPASSRLS; `show` không pending; down bị chặn khi có dữ liệu                                                                                                                                                                                                                                                                                                                                                                                                          |
| Upgrade DB có fixture      | Không áp dụng: catalog mới có một migration khởi tạo, chưa có schema cũ để nâng cấp. Migration sau phải bổ sung test upgrade theo ADR13                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Grants/RLS runtime         | `integration`: không tenant context thấy 0 row; WITH CHECK chặn ghi chéo tenant; FK composite; snapshot/lịch sử giá/audit append-only; không DDL                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Seed idempotent            | `integration`: seed hai lần không đổi số row                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Không phát sinh DB2/DB3 mới trong issue này. UI dùng mock/fake adapter có test riêng trong `apps/*/src/features/catalog/*.test.ts(x)`.

## Tích hợp với identity, workforce, booking thật (issue #13, T-M2-D6)

`pnpm --filter @spa/catalog-service test:stack` (cần Docker) build workspace, tạo PostgreSQL 16 + Redis 7 dùng bỏ được, provisioning bằng `docker/postgres-init.sh` (6 DB, role `*_app`, REVOKE CONNECT PUBLIC; migration chạy bằng superuser container nên đường default privileges của `spa_admin` trong compose không được kiểm ở đây), migrate từng service bằng migration của chính nó, seed identity và catalog (seed catalog chạy hai lần, checksum mọi bảng phải giữ nguyên), rồi chạy identity/catalog/workforce/booking như process riêng và `test/stack.test.cjs`. Seed và test dùng chung một thời điểm (`SEED_NOW`/`STACK_NOW`) nên không lệch ngày D khi chạy qua nửa đêm VN. Các test chạy tuần tự, dùng chung trạng thái.

| Kịch bản             | Kết quả kiểm                                                                                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JWT thật + RBAC      | Token đăng nhập từ identity được catalog chấp nhận qua access-context live; CUSTOMER 403; BM chỉ thấy chi nhánh mình; public services resolve tenant qua identity directory                          |
| IT03 (phần catalog)  | Workforce tạo hồ sơ/ca/publish; ca điều động sang A2 được workforce kiểm qua `catalog /internal/branches` với JWT TO; chi nhánh catalog không biết → 404 `NOT_FOUND`; snapshot workforce có đủ 2 KTV |
| IT04 loại tài nguyên | Đối chứng: 09:00 có slot cho cả hai dịch vụ; giữ chăm sóc da lấy đúng phòng + máy; còn KTV rảnh nhưng phòng đã giữ → 09:00 biến mất, 10:00 còn, quầy chỉ định KTV rảnh vẫn 409 `SLOT_TAKEN`          |
| IT04 số lượng        | Định mức 2 phòng: giữ chỗ lấy cả hai phòng; còn KTV rảnh nhưng hết phòng → 09:00 biến mất, đặt hộ 409                                                                                                |
| IT02                 | Đổi giá sau publish: giữ chỗ ngày đã publish vẫn 500.000; workforce đã publish nhưng catalog chưa → 409 `PLANNING_DAY_NOT_PUBLISHED`; catalog publish ngày mới → 550.000                             |
| Ngày nghỉ / bất biến | KTV có ca ngày nghỉ nhưng snapshot catalog openAt/closeAt null → booking không slot; các ngày revision 1; booking giữ bản sao round-trip không mất dữ liệu của snapshot catalog ngày D               |

Kịch bản này đã phát hiện và dẫn tới bản sửa identity (#68): access token chứa `passwordHash` và thiếu `iss`/`aud` nên workforce từ chối mọi token. Suite không nằm trong `test:integration` của CI vì cần build và chạy cả bốn service.
