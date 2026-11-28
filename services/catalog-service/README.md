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
