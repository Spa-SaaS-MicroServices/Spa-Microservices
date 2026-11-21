# Kiến trúc, dữ liệu và quyết định [đã chốt]

**[đã chốt] Baseline 1.0.1 có hiệu lực từ2026-11-15 theo yêu cầu chủ project.** Đây là quyết định thiết kế để5 người triển khai song song, không còn trạng thái chờ duyệt ngày1. Giữ nguồn/lý do của mọi thay đổi so với monolithic; không coi thiết kế đích là hành vi nguồn hoặc chức năng đã implement. Contract HTTP/event là định nghĩa transport duy nhất.

## 1. Ranh giới và ownership

| Service / owner                 | Sở hữu P0                                                                                                                 | Không sở hữu                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| identity-service / Member-1     | users, refresh tokens, customer identity/profile, tenant directory/status seeded                                          | staff profile, lịch và tiền; onboarding/billing P1 |
| catalog-service / Member-2      | branch, opening/holiday, category/service/base-price history, resource type/resource/requirements, planning snapshot ngày | occupancy/giữ chỗ; inventory P2                    |
| workforce-service / Member-3    | staff profile/specialties/rate, work shift, published planning day, commission/audit                                      | credential/login, appointment state                |
| booking-service / Member-4      | appointment/item/item_resource, slot_hold/occupancy, status history, planning snapshots đã dùng, customer search façade   | master catalog/ca, thu tiền                        |
| payment-service / Member-5      | invoice/item, payment transaction, invoice projection từ completed event                                                  | đổi trạng thái booking, SaaS billing P1            |
| notification-service / Member-5 | email requests, reminder schedule/projection, send logs, BullMQ worker                                                    | nguồn sự thật appointment/tenant                   |
| api-gateway / Member-1          | routing, CORS, requestId, giới hạn body, timeout                                                                          | business orchestration, DB, authority RBAC         |

Hai web chia theo vertical feature. Phần dùng chung gateway/Docker/CI/root/router chỉ Member-1 sửa. Member-5 sở hữu hai service nhỏ cùng feature checkout; không kiêm billing thuê bao P0.

```mermaid
flowchart LR
  A[Web admin] --> G[Gateway :3000]
  C[Web khách] --> G
  G --> I[identity]
  G --> K[catalog]
  G --> W[workforce]
  G --> B[booking]
  G --> P[payment]
  G --> N[notification logs]
  B -->|HTTP planning bất biến| K
  B -->|HTTP planning bất biến| W
  W -->|HTTP kiểm branch| K
  K -->|HTTP access context| I
  W -->|HTTP access context/account| I
  B -->|HTTP customer/access context| I
  P -->|HTTP access context| I
  N -->|HTTP access context| I
  B --> O[Outbox trong booking DB]
  O --> Q[Redis / BullMQ queues theo consumer]
  Q --> N
  Q --> W
  Q --> P
```

Không có vòng gọi HTTP đồng bộ. Business write booking không gọi payment/notification/workforce commission. Consumer không gọi ngược producer để commit. Event flow booking→workforce/payment/notification; P0 không có event trả ngược booking. Identity down: protected requests fail503 (không fallback cho ghi); guest public read có thể hoạt động với directory đã xác minh khi bootstrap, nhưng không đặt lịch nếu không recheck tenant được.

## 2. Database và transaction

- Một PostgreSQL16 container để giảm RAM; **6 database riêng**, 6 runtime role riêng, không FDW/dblink/cross-DB connection. Production tách instance vẫn không đổi ownership.
- Init tạo DB/role/extension btree_gist; chưa có bảng nghiệp vụ. Migration mỗi service chạy bằng migration credential; runtime role `_app` không DDL/BYPASSRLS/superuser.
- Runtime role mỗi DB: revoke PUBLIC CONNECT trên database của mình, grant riêng app role + migration role; Postgres không hỗ trợ DENY, phải revoke PUBLIC ở **mọi DB**. Migration task kiểm tra cross-DB connect bị từ chối. Scaffold init thực hiện phần này.
- Bảng tenant-scoped: tenant_id NOT NULL; FORCE RLS. Giao dịch đặt `app.tenant_id`, `app.customer_id`, `app.user_id`, `app.role` bằng SET LOCAL qua tham số, không SET tồn tại qua pool. Policy platform chỉ khi role=SUPER_ADMIN do JWT/context đã kiểm tra; runtime không tự bypass RLS.
- FK chỉ trong cùng service DB. External IDs là uuid + validation qua contract hoặc immutable snapshot, không tạo FK tới DB khác.
- Source monolith có nhiều transaction đa module. Đích chỉ atomic **trong một service**, không 2PC. Side effects qua outbox/inbox; consistency và lỗi ở events.md.

### Cột/constraint chung (áp dụng mọi bảng dưới nếu không ngoại lệ)

`id uuid PK default gen_random_uuid()`, `created_at timestamptz NOT NULL default now()`. Bảng mutable thêm `updated_at timestamptz NOT NULL default now()` và `version int NOT NULL default1 CHECK>0`; bảng tenant thêm `tenant_id uuid NOT NULL`. Text input trim + validation OpenAPI. Tiền numeric(12,2) nhưng P0 VNĐ nguyên; CHECK amount>=0 trừ dòng điều chỉnh hoa hồng. Không xóa cứng master có lịch sử.

Mỗi service có:

| Table              | Cột riêng                                                                                                                                                                                                                                                          | Constraint/index                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| audit_log          | tenant_id nullable cho platform, actor_id uuid, action varchar80, entity_type varchar80, entity_id uuid, before_data jsonb nullable, after_data jsonb nullable, reason text nullable, request_id uuid                                                              | append-only; index(tenant_id,entity_id,created_at); không ghi hash/token/PII thừa vào snapshot             |
| idempotency_record | actor_id uuid, operation varchar160, key varchar128, request_hash char64, state varchar16, response_status smallint nullable, response_body jsonb nullable, expires_at timestamptz                                                                                 | UNIQUE(actor_id,operation,key); CHECK state=PENDING/DONE; index expires_at; mutation và record cùng TX     |
| outbox_event       | tenant_id, event_id uuid, event_type varchar100, aggregate_id uuid, aggregate_version int, occurred_at timestamptz, request_id uuid, payload jsonb, destinations jsonb, delivered_destinations jsonb default[], next_attempt_at timestamptz, attempts int default0 | UNIQUE(event_id); index(next_attempt_at) cho chưa đủ destinations; worker chỉ giao sau commit              |
| inbox_event        | tenant_id, event_id uuid, consumer varchar80, handled_at timestamptz                                                                                                                                                                                               | UNIQUE(consumer,event_id); insert inbox cùng transaction với side effect; chỉ consumer có bảng này cần tạo |

P0 producer chỉ booking. Service khác chỉ cần outbox khi task thêm side effect rõ ràng; không tạo bảng trống để tăng số lượng. Idempotency/audit cần ở mọi service có write. Notification đọc logs có auth riêng.

## 3. Mô hình dữ liệu từng service

### identity-service

Triển khai Sprint 1 Member-1: TypeORM records/adapters theo mô hình dưới, migration `1794787200000-InitialIdentity` (DB2 khởi tạo schema), không đổi API/event baseline1.0.1. Identity global dùng truy vấn có scope rõ tại application; audit bật FORCE RLS và append-only với runtime role. Audit `after_data` chỉ thêm `branchId` của actor, không lưu token/hash hoặc payload sức khỏe. Recovery initial schema: chỉ down trước khi có dữ liệu; khi đã có dữ liệu phải forward-fix/restore theo ADR13.

| Table            | Cột riêng                                                                                                                                                      | Ràng buộc/ownership                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| tenant           | name varchar120, subdomain varchar63, status varchar20, tax_rate numeric(5,4) default.08, cancel_window_hours int default2                                     | UNIQUE(subdomain); status enum source; tax_rate0..1; nền tảng không tenant-RLS, filter rõ public/SA                                                |
| users            | email varchar254, password_hash text, role varchar24, tenant_id uuid nullable, branch_id uuid nullable, is_active bool defaulttrue, token_version int default1 | UNIQUE(lower(email)); role6 giá trị; SA/CUSTOMER tenant null, staff roles tenant nonnull; tenant FK nội bộ; branch external ID                     |
| customer_profile | user_id uuid nullable, full_name varchar120, phone varchar11, health_notes text nullable                                                                       | UNIQUE(user_id) khi nonnull; phone indexed **không unique toàn hệ thống**; global identity, không tenant RLS, self-policy hoặc explicit auth query |
| refresh_token    | user_id uuid, token_hash char64, family_id uuid, expires_at timestamptz, revoked_at timestamptz nullable                                                       | UNIQUE(token_hash); FK users; replay revoked token revoke family; khóa refresh row khi rotate                                                      |

Credential staff/tenant seeded P0; profile staff không chứa password. Refresh lưu hash, không token plaintext. Walk-in phone trùng trả kết quả trong scope được phép, không tự gộp hồ sơ theo phone. Search exact phone hỗ trợ quầy trên identity toàn hệ thống, kể cả khách chưa đến branch; trả id/fullName/phone và email=null, không healthNotes/lịch sử bên khác. Đăng ký luôn tạo customer_profile mới; không claim/relink theo phone dù trùng một hay nhiều profile. Profile cũ và customer_id trên giao dịch giữ nguyên; xác minh/nối hồ sơ là P1 theo ADR14. **P0 đã chốt booking local projection, không tạo customer_branch_link trong identity và không thêm customer.visited.v1:** booking giữ tên/SĐT snapshot khách đã đặt ở branch; gọi identity exact-phone chỉ khi không có local match. Internal search identity contract chỉ exact phone, reject q không phải số bằng400. Không quét global theo tên.

### catalog-service

| Table                        | Cột riêng                                                                                                                                                                                | Ràng buộc/ownership                                                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| branch                       | name varchar120, address varchar255, lat numeric nullable, lng numeric nullable, opening_hours jsonb, holidays jsonb, is_active bool                                                     | UNIQUE(tenant_id,id); giờ ngày không lặp; local date có thật                                                            |
| service_category             | name varchar120, is_active bool                                                                                                                                                          | UNIQUE(tenant_id,lower(name))                                                                                           |
| service                      | category_id uuid nullable, name varchar120, description varchar2000 nullable, image_url varchar255 nullable, duration_minutes int, commission_rate numeric(5,4) nullable, is_active bool | FK category cùng tenant; duration1..600; rate0..1                                                                       |
| service_price                | service_id uuid, amount numeric(12,2), effective_from timestamptz, effective_to timestamptz nullable, changed_by uuid                                                                    | FK service cùng tenant; no-overlap daterange/tstzrange theo service; P0 giá cơ bản hiện tại, lịch sử giữ                |
| resource_type                | name varchar120, is_active bool                                                                                                                                                          | UNIQUE(tenant_id,lower(name))                                                                                           |
| resource                     | branch_id uuid, type_id uuid, name varchar120, status varchar16, is_active bool                                                                                                          | FK branch/type cùng tenant; status AVAILABLE/MAINTENANCE; không IN_USE master                                           |
| service_resource_requirement | service_id uuid, resource_type_id uuid, quantity int                                                                                                                                     | UNIQUE(tenant_id,service_id,resource_type_id); quantity1..20; FK nội bộ cùng tenant                                     |
| catalog_planning_day         | branch_id uuid, local_date date, revision int default1, snapshot jsonb, published_at timestamptz                                                                                         | UNIQUE(tenant_id,branch_id,local_date); immutable snapshot JSON đúng CatalogPlanning; mở cửa/giá/resources/requirements |

Publish khóa branch-day và master đọc liên quan trong transaction REPEATABLE READ; INSERT unique. Ngày nghỉ vẫn publish snapshot openAt/closeAt=null. Giá thay đổi sau publish áp ngày chưa publish, không sửa giá snapshot. GET public service trả giá hiện tại, màn chọn ngày dùng quote từ hold làm giá giao dịch chính xác.

### workforce-service

| Table                  | Cột riêng                                                                                                                                                                                                                                                                               | Ràng buộc/ownership                                                                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| staff_profile          | user_id uuid, branch_id uuid, full_name varchar120, phone varchar11, service_ids uuid[] default{}, commission_rate numeric(5,4) nullable, is_active bool                                                                                                                                | UNIQUE(tenant_id,user_id); validate account/branch cùng tenant; service IDs catalog external                                                                                       |
| work_shift             | staff_id uuid, branch_id uuid, local_date date, start_at/end_at timestamptz, created_by uuid                                                                                                                                                                                            | FK staff cùng tenant; start<end cùng ngày VN; EXCLUDE(tenant_id=,staff_id=,tstzrange&&) mọi branch                                                                                 |
| workforce_planning_day | branch_id uuid, local_date date, revision int default1, snapshot jsonb, published_at timestamptz                                                                                                                                                                                        | UNIQUE(tenant_id,branch_id,local_date); immutable StaffPlanning                                                                                                                    |
| commission_record      | appointment_item_id uuid, staff_id uuid, branch_id uuid, base_amount numeric, applied_rate numeric(5,4), rate_source varchar8, amount numeric, pay_period char7, original_id uuid nullable, reverses_record_id uuid nullable, note text nullable, actor_id uuid, event_id uuid nullable | UNIQUE(tenant_id,appointment_item_id) WHERE original_id IS NULL AND reverses_record_id IS NULL; UNIQUE(reverses_record_id) nonnull; adjustment FK commission_record, amount gốc>=0 |

Publish khóa **tenant-day** để kiểm tra dispatch staff giữa branch, snapshot ca/chuyên môn/rate. Sửa ca ngày có bất kỳ published snapshot chứa staff đó →409 để tránh thay ca chéo branch. Update staff master không sửa snapshot đã publish. Hoa hồng từ event item.done giữ đúng snapshot gửi đến; event duplicate insert inbox không ghi thêm. Điều chỉnh lock original + sum adjustment/reversal; amount net không<0.

### booking-service

Triển khai T-M4-D1 (issue #22): migration `1794933404773-InitialBooking` (DB2 khởi tạo schema) theo mô hình dưới, không đổi API/event 1.0.1. Ràng buộc bổ sung so với bảng: cột chung `updated_at/version` cho mọi bảng mutable (kể cả `slot_hold`, `occupancy`); `slot_hold` TTL ≤10 phút, FK `(tenant_id,branch_id,local_date,catalog_revision,workforce_revision)` tới `planning_snapshot` đã dùng; occupancy đúng một chủ, dòng hold bắt buộc `expires_at`; trigger chặn chuyển trạng thái sai và mở lại terminal; history chỉ ghi các cạnh state machine. RLS: nhân sự theo tenant; khách theo `app.customer_id` chỉ đọc hold/lịch/item của mình ở mọi spa, ghi luôn cần tenant context; outbox chỉ context nội bộ `OUTBOX_DISPATCHER` đọc mọi tenant và cập nhật cột giao nhận. `booking_app` chỉ UPDATE cột trạng thái/giờ, giá/rate/khách/mã bất biến; không có `inbox_event` P0. Chi tiết, recovery và kiểm chứng tại `services/booking-service/README.md`.

| Table                      | Cột riêng                                                                                                                                                                                                                                                                                                                                                                                                                       | Ràng buộc/ownership                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| appointment                | branch_id uuid, customer_id uuid, customer_name varchar120, customer_phone varchar11, customer_email varchar254 nullable, code varchar40, start_at/end_at timestamptz, status varchar20, booked_by uuid nullable, note text nullable, tax_rate numeric(5,4), deposit_mode varchar8 default NONE, deposit_amount numeric default0, cancellation_cause varchar8 nullable, cancel_reason text nullable, cancelled_by uuid nullable | UNIQUE(tenant_id,code); status P0; deposit_mode=NONE, amount0; index(tenant_id,branch_id,start_at), (customer_id,start_at)                                                          |
| appointment_item           | appointment_id uuid, service_id uuid, service_name varchar120, staff_id uuid, staff_name varchar120, unit_price numeric, service_commission_rate numeric nullable, staff_commission_rate numeric nullable, start_at/end_at timestamptz, status varchar16                                                                                                                                                                        | FK appointment cùng tenant; UNIQUE(tenant_id,id); start<end; immutable price/rates; index staff/time                                                                                |
| appointment_item_resource  | appointment_item_id uuid, resource_id uuid                                                                                                                                                                                                                                                                                                                                                                                      | UNIQUE(tenant_id,appointment_item_id,resource_id); FK item cùng tenant                                                                                                              |
| slot_hold                  | customer_id uuid, branch_id uuid, local_date date, start_at/end_at timestamptz, expires_at timestamptz, consumed_at timestamptz nullable, planned_items jsonb, catalog_revision int, workforce_revision int, tax_rate numeric                                                                                                                                                                                                   | index expires_at; immutable planned price/rate; lock before consume                                                                                                                 |
| occupancy                  | tenant_id, kind varchar8, subject_id uuid, branch_id uuid, start_at/end_at timestamptz, hold_id uuid nullable, item_id uuid nullable, expires_at timestamptz nullable, released_at timestamptz nullable                                                                                                                                                                                                                         | kind STAFF/RESOURCE; exactly1 owner hold/item; EXCLUDE USING gist(tenant_id WITH =,kind WITH =,subject_id WITH =,tstzrange(start_at,end_at,'[)') WITH &&) WHERE released_at IS NULL |
| appointment_status_history | appointment_id uuid, from_status varchar20 nullable, to_status varchar20, change_kind varchar24, actor_id uuid, reason text nullable                                                                                                                                                                                                                                                                                            | append-only; index(tenant_id,appointment_id,created_at,id)                                                                                                                          |
| planning_snapshot          | branch_id uuid, local_date date, catalog_revision int, workforce_revision int, catalog_data jsonb, workforce_data jsonb                                                                                                                                                                                                                                                                                                         | UNIQUE(tenant_id,branch_id,local_date); chỉ dữ liệu bất biến từ publish APIs                                                                                                        |

occupancy không dùng `now()` trong partial EXCLUDE (Postgres predicate phải immutable). Trước query/insert trong khóa tenant-day: UPDATE expired occupancy SET released_at=now() WHERE expires_at<=now(); mọi thao tác tạo/consume/reschedule gọi bước này. Cleanup job quét bù, không phải điều kiện đảm bảo đúng. Planner loại hold của chính request lúc consume, nhưng không loại hold khách khác. Lịch tương lai hiện tại không có resource master state IN_USE.

Snapshot remote lấy trước local transaction, chỉ chấp nhận ngày publish; không HTTP khi giữ DB lock. Chống chồng nhân viên toàn tenant, không chỉ branch. Reschedule lock sorted(tenant,date cũ,date mới); nhả occupancy cũ + ghi mới trong một TX, conflict rollback cả. Chiếm dụng giữ đến khi CANCELLED/NO_SHOW hoặc endAt đã qua; DONE không nhả phần tương lai ngoài quy tắc nguồn.

### payment-service

| Table               | Cột riêng                                                                                                                                                                                                             | Ràng buộc/ownership                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| invoice             | appointment_id uuid, branch_id uuid, customer_id uuid, status varchar8, subtotal/tax_amount/total/deposit_applied/amount_due numeric(12,2), tax_rate numeric(5,4), paid_at timestamptz nullable, source_event_id uuid | UNIQUE(tenant_id,appointment_id); amounts>=0; amount_due=total-deposit_applied; P0 deposit_applied=0  |
| invoice_item        | invoice_id uuid, appointment_item_id uuid, service_name varchar120, quantity int default1, unit_price/line_total numeric                                                                                              | FK invoice cùng tenant; UNIQUE(invoice_id,appointment_item_id); quantity=1                            |
| payment_transaction | invoice_id uuid, branch_id uuid, customer_id uuid, purpose varchar24 default INVOICE_SETTLEMENT, method varchar8, amount numeric, status varchar8 default SUCCESS, actor_id uuid, request_id uuid                     | UNIQUE(tenant_id,invoice_id,purpose); FK invoice cùng tenant; amount>0; method CASH/CARD; append-only |

Consumer completed kiểm schema/tenant/appointment DONE, tính tiền từ snapshot, insert inbox+invoice+items atomic. Không gọi booking để lấy lại giá. Duplicate source event hoặc event khác cùng appointment vẫn chỉ một invoice; payload khác cùng appointment → quarantined conflict, không ghi đè. FE poll invoices?appointmentId; chưa có trả items=[], không404/lỗi giả. Cashier command locks invoice, 2 request khác key vẫn một settlement. Không có method refund P0.

### notification-service

| Table                  | Cột riêng                                                                                                                                                                                                                            | Ràng buộc/ownership                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| appointment_projection | appointment_id uuid, branch_id uuid, customer_id uuid, schedule_version int, status varchar20, start_at timestamptz, recipient varchar254 nullable, customer_name varchar120, code varchar40                                         | UNIQUE(tenant_id,appointment_id); chỉ áp aggregateVersion cao hơn, bỏ side effect cũ                                                                            |
| email_request          | appointment_id uuid, branch_id uuid, schedule_version int, recipient varchar254 nullable, template varchar48, due_at timestamptz, state varchar16, attempts int default0, last_error text nullable, lease_until timestamptz nullable | UNIQUE(tenant_id,appointment_id,schedule_version,template); state QUEUED/SENDING/SENT/FAILED/SKIPPED; index(state,due_at); retry scheduler đọc DB khi Redis mất |
| notification_log       | email_request_id uuid, branch_id uuid, status varchar16, attempt_no int, error_code varchar80 nullable, sent_at timestamptz nullable                                                                                                 | append-only log; index(tenant_id,branch_id,created_at); không trả SMTP credentials                                                                              |

Notification chỉ được gửi email tự xây từ template escape HTML, không nhận HTML từ event/client. Out-of-order: latest projection wins; reminder check version/status lần cuối trước SMTP. Exactly-once SMTP không đảm bảo (crash sau SMTP accepted trước ghi SENT): ghi rõ at-least-once, email có Message-ID cố định để hỗ trợ dedupe nhưng không hứa nhà cung cấp sẽ dedupe. Timeout mơ hồ → FAILED/UNKNOWN, không retry tự động nếu có thể đã nhận; owner kiểm log trước retry. Event lag có thể gửi reminder sát lúc hủy; không dùng email làm nguồn trạng thái.

## 4. Bảo mật và tenant

| Actor       | Context/RLS                                                                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TO/BM/RC/ST | tenantId JWT + live identity access context; bảng tenant policy tenant_id matches; BM/RC/ST thêm branch hoặc staff ownership theo endpoint                 |
| CUSTOMER    | customerId từ access context, own rows; hold/booking resolve tenant operational; không được gửi user/customerId giả                                        |
| SUPER_ADMIN | Chỉ platform directory/logs theo contract, không mặc nhiên quyền mọi endpoint; audit truy cập platform                                                     |
| Guest       | Chỉ public catalog/directory/slots; resolve tenant status; không healthNotes/contact nhân viên                                                             |
| Worker      | Xử lý event từ outbox service tin cậy trong Docker network, validate envelope + tenant_id payload khớp nhau; SET LOCAL theo event; không PUBLIC RLS bypass |

Mọi request protected verify signature/exp + gọi `identity /internal/access-context/{sub}` trong3s để kiểm isActive/token_version/tenant status. P0 không cache authorization. CUSTOMER role không bị ép tenant từ body; chỉ chọn spa. Riêng chế độ AUTHORIZATION, identity response User id phải bằng JWT sub; role/tenant/branch/customer phải khớp, lệch401 yêu cầu login lại. Suspended tenant: TO có thể login nhưng không ghi master/booking; nhân sự không login/refresh, token cũ bị từ chối ở live check; khách vẫn xem lịch cũ nhưng không đặt/đổi mới. P0 seed ACTIVE/SUSPENDED, không tạo API mở khóa giả.

DB RLS tenant không đủ branch/customer: repository thêm filter và guard kiểm server-side. Guess UUID không lộ existence; trả404 với resource ngoài scope. Exception global identity tables không bật tenant RLS, bắt buộc query hạn chế và audit. Cross-tenant FK trong cùng DB dùng composite(tenant_id,id). Internal APIs require service token + bearer actor khi phục vụ request; public directory calls không có actor chỉ quyền read public.

Demo local HTTP loopback; không công bố network. Docker bind port DB/Redis chỉ127.0.0.1, services chỉ expose internal. Secrets .env không commit; không đọc/sao chép .env monolithic. Credential DB dev là public fixture, không tái sử dụng deployment. JWT_SECRET chung HS256 để giảm hạ tầng [đã chốt]; chuyển asymmetric/JWKS là P1, không tự thay từng service.

### JWT/session đích [đã chốt]

Access JWT HS256, issuer `spa-identity`, audience `spa-api`, TTL900s. Payload gồm `sub` (userId), `role`, `tenantId`, `branchId`, `customerId`, `tokenVersion`, `iat`, `exp`; các scope nullable đúng User schema. Mỗi service kiểm algorithm cố định, signature, issuer/audience/exp và đối chiếu live access-context. Không nhận algorithm do client chọn.

Refresh token là opaque random256-bit, DB chỉ lưu SHA256 hash và familyId; rotate dưới row lock, replay token revoked thu hồi family. Đây là **[đã chốt] thay refresh JWT của nguồn** để thu hồi/rotation đơn giản, nên bộ khung không có JWT_REFRESH_SECRET. Chỉ identity giữ/kiểm refresh; không truyền sang các service khác. Logout thu hồi token hiện tại; logout-all là P1. Cả refresh/logout phải chống trả token trong log.

## 5. Quyết định và thay đổi baseline

| ID    | Quyết định [đã chốt]                                             | Lý do / trạng thái                                                                      |
| ----- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| ADR01 | 6 nghiệp vụ + gateway, DB riêng cùng PG instance                 | Cân bằng ownership, demo local; Đã chốt2026-11-15; áp dụng ngay, không cổng duyệt ngày1 |
| ADR02 | BullMQ giữ stack; fan-out theo queue từng consumer, outbox/inbox | Không thêm broker mới; không broadcast trên một queue chia worker                       |
| ADR03 | P0 NONE, invoice cash/card; SaaS billing/VNPay P1                | Nguồn money integration chưa đủ; tránh gọi code hiện tại “đã hoàn chỉnh”                |
| ADR04 | Publish planning bất biến theo ngày, không sửa khẩn cấp P0       | Loại remote mutable-read race mà không distributed lock/2PC                             |
| ADR05 | COMPLETED event tạo invoice eventual, FE polling                 | Không giả atomic cross-DB                                                               |
| ADR06 | Snapshot commission rate lúc đặt khác source lúc DONE            | Producer event đầy đủ, không cross-service query tại hoàn tất                           |
| ADR07 | RBAC chọn BA D1/D2, login reset chọn source code                 | Giải quyết mâu thuẫn cụ thể, đã nêu A06/A07                                             |
| ADR08 | Một writer mỗi root/contract/UI feature                          | Tránh conflict; phối hợp bằng PR thay đổi contract                                      |

Tất cả ADR01–ADR14 là **ACCEPTED**, có hiệu lực2026-11-15; người chốt là Tech Lead theo yêu cầu chủ project trong chat. Không ghi rằng cả5 thành viên hay giảng viên đã review. Mỗi thay đổi sau đóng băng phải có PR với ngày/owner/lý do và FR/data/test/task ảnh hưởng. Thay API/event/ý nghĩa nghiệp vụ cần version/review producer-consumer tương ứng; DB nội bộ giữ nguyên hành vi theo ADR13 không buộc đổi contract version. Không mở lại thiết kế bằng lựa chọn riêng của một agent.

### Quyết định bổ sung đã chốt

| ID    | Quyết định ACCEPTED                                                                                              | Lý do/phạm vi                                                                                                                       |
| ----- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| ADR09 | Access JWT HS256 15m + opaque refresh256-bit7d, rotation/revoke; sessionStorage refresh chỉ demo local           | Một cơ chế thống nhất, không giữ hai lựa chọn refresh JWT/opaque song song; khác nguồn được ghi tại mục JWT                         |
| ADR10 | Khách auto-assign KTV; quầy chỉ định; reschedule giữ danh sách dịch vụ; walk-in không tự gộp theo phone          | Giới hạn P0 rõ; chống nhập nhằng global identity và giảm UI/API phụ                                                                 |
| ADR11 | Internal tenant lookup, branch lookup và hai chế độ access-context xác định trong OpenAPI                        | Service không phải tự tạo endpoint để kiểm tenant/status/tax, branch hoặc tài khoản staff                                           |
| ADR12 | Freeze contract1.0.0 trước ngày1;35 daily packets;6h/người/ngày là định mức ước lượng; P1/P2 ngoài cam kết       | Không có cổng chờ contract ngày1; không biến estimate thành cam kết giờ thực tế của thành viên                                      |
| ADR13 | DB thay đổi có kiểm soát: DB1/DB2/DB3, migration độc lập mỗi service, upgrade/backfill/recovery và compatibility | Giữ quy tắc migration nguồn, bổ sung vận hành cho DB tách service; nội bộ không mặc định đổi API; quy trình duy nhất ở CONTRIBUTING |

Khi chốt ADR13, contract bundle vẫn1.0.0 vì chỉ bổ sung quy trình DB. Bản 1.0.1 bổ sung quyết định ADR14 bên dưới; schema HTTP/event không đổi. Mô hình DB ở mục3 là trạng thái hiện hành: khi migration thay schema nội bộ, cập nhật đúng mục service và ghi history trong PR, không giữ song song hai schema mâu thuẫn. Migration đã merge/applied là lịch sử bất biến, không sửa để khớp model mới. Quy tắc phân loại/review/naming/transaction/rollback nằm tại `CONTRIBUTING.md` mục “Thay đổi database khi triển khai”; local/test/backup ở `docs/04-development-and-testing.md` mục9.

### ADR14 — Khách hàng tối thiểu toàn hệ thống, không tự claim walk-in và scope suspended

ACCEPTED ngày 2026-11-15 bởi chủ project trong chat. Giữ lookup SĐT chính xác toàn identity chỉ id/fullName/phone (email=null), tên chỉ trong snapshot branch; không cấp quyền giao dịch ngoài branch. Register email mới luôn tạo user/profile mới, không nối lịch sử theo phone; workflow xác minh/nối hồ sơ P1. FR-BILL-06 enforcement seeded là P0, workflow quản lý trạng thái/billing P1. Quy tắc đầy đủ tại baseline mục10, AC ở testing mục4.1.

Ảnh hưởng: identity producer, booking consumer và auth/booking UI; task T-M1-D2/D3/D5, T-M4-D3/D4/D5; các service còn lại tiếp tục theo guard P0 hiện có. Bundle 1.0.1 đồng bộ sáu OpenAPI và generated descriptions; không đổi HTTP path/request/response shape, event.v1 hoặc data schema. Không migration/backfill, không thay dữ liệu, không cần replay event mới. Existing snapshots/queued events giữ nguyên; không join lịch sử theo phone. Review producer/consumer thực hiện trên PR, không tuyên bố các member đã review.

### Tra cứu nội bộ và ranh giới authorization

- Booking và public catalog dùng `GET identity-service:3101/internal/tenants/{tenantId}` (HTTP đầy đủ có scheme http://) để resolve tenant/status/tax/cancelWindowHours. Bắt buộc X-Internal-Token; request từ người đăng nhập forward Bearer JWT. Không actor thì chỉ tenant trong public directory (TRIAL/ACTIVE/PAST_DUE/SUSPENDED), PENDING/REJECTED trả404. Booking từ chối tạo/đổi mới nếu SUSPENDED. Không dựa vào danh sách tenant đã cache để cho phép ghi.
- Workforce dùng `GET catalog-service:3102/internal/branches/{branchId}?tenantId=...` với service token và JWT TO/BM để kiểm branch cùng tenant còn active. BM có thể đọc metadata branch nhận điều động cùng tenant, không được ghi staff của branch gốc khác. Service IDs kiểm qua public catalog detail theo tenant/branch đã resolve. Không truy DB catalog.
- `GET identity /internal/access-context/{userId}?purpose=AUTHORIZATION` là kiểm phiên: userId=JWT.sub. Identity kiểm caller bằng JWT + users DB của chính nó, không gọi đệ quy lại access-context.
- `purpose=STAFF_LOOKUP` chỉ TO/BM, service token + JWT; target user phải cùng tenant, role BM/RC/STAFF, BM chỉ target home branch mình. Response userId là target staff, **không** so target với JWT.sub như chế độ AUTHORIZATION. Workforce kiểm userId/tenant/branch/isActive trước tạo profile. Không dùng endpoint này để cấp quyền caller.
- Identity customer lookup: CUSTOMER chỉ profile mình. RC/BM phải gửi tenantId/branchId khớp JWT và exact phone đúng profile; identity trả id/fullName/phone, email=null kể cả profile đã giao dịch tại branch; không trả lịch sử từ lookup. Booking tìm theo tên trên appointment snapshot local; với lịch cũ có thể lấy email snapshot local, không có thì SKIPPED mail. Đặt hộ gửi `customerPhone` lấy từ kết quả tra cứu/walk-in để booking gọi getCustomer đúng quy tắc trên; không gửi SĐT thì chỉ dùng snapshot lịch cũ của khách tại branch. Không tạo customer_branch_link/event mới để giải quyết tìm khách trong P0.

### Changelog baseline

| Version                   | Ngày       | Nội dung                                                                                                                                        |
| ------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.0.0                     | 2026-11-15 | Đóng băng toàn bộ P0, ADR01–12, API/event/security/UI/ownership; loại bỏ cổng duyệt ngày1; chốt internal lookups và giữ35 task đồng bộ          |
| 1.0.0 — bổ sung quy trình | 2026-11-15 | Chốt ADR13: phân loại DB1/DB2/DB3, migration/backfill/upgrade/recovery và event compatibility; không thay API/event/P0 nên giữ contract version |
| 1.0.1                     | 2026-11-15 | ADR14: chốt phạm vi lookup, không claim walk-in khi đăng ký, sửa FR-BILL-06 P0; đồng bộ AC/task, không đổi transport/event/data schema          |

### Dữ liệu công khai và snapshot nội bộ đã chốt

HTTP AppointmentItem/AssignedAppointmentItem không trả staffCommissionRate/serviceCommissionRate; public catalog dùng PublicService không có commissionRate. Các rate vẫn được lưu trong booking DB và payload event nội bộ theo events.md để tính hoa hồng; không serialize nguyên entity/event lên response khách. Workforce staff list khi caller=RC phải redact commissionRate=null; TO/BM chỉ xem theo scope, ST xem hoa hồng mình qua /me/commissions. Đây là giới hạn field-level bên cạnh RBAC endpoint. Cả nội dung lịch/danh mục và dữ liệu tính tiền đều phải có test chống lộ field ra public APIs.
