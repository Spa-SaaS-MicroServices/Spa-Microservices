# Local, kiểm thử, tích hợp và demo

Chạy local hằng ngày: trên máy mới mở Docker Desktop, chạy `pnpm install --frozen-lockfile` và `pnpm local:setup` một lần ở root. Setup tạo project cố định `spa-local`, build, migrate/seed database riêng và chạy acceptance. Sau đó dùng `pnpm start` để bật toàn bộ stack không build/migrate/seed, `pnpm stop` để dừng và giữ dữ liệu, `pnpm logs` để xem log. Admin/client/gateway ở cổng 5173/5174/3000. Cấu hình và secret riêng từng máy được giữ trong `.local-stack/`, bị loại khỏi Git và Docker build context; giữ thư mục này để truy cập lại database. Setup từ chối chạy lại trên project đã có; lỗi setup cần kiểm tra log và phục hồi có chủ đích. Dừng stack cũ đang chiếm cùng cổng trước khi chạy. Khi code thay đổi, build lại image tương ứng trước khi start. `stack:docker` bên dưới vẫn dành cho kiểm chứng cô lập, mỗi lần tạo project mới.

## 1. Bộ khung hiện có và điều kiện chạy

Sáu service đã có implementation nghiệp vụ, migration và test; hai web có auth/catalog/workforce/booking/checkout theo phạm vi từng cổng. Bộ acceptance sáu service dùng API thật, cùng hướng dẫn Docker và trình duyệt, ở mục 10. Các kết quả scaffold ngày 2026-11-15 tại mục 8 là bằng chứng lịch sử, không mô tả trạng thái code mới nhất.

Node>=22; pnpm11.20.0; Docker Desktop Linux containers + Compose v2. Dự trù local8GB RAM trở lên [mục tiêu môi trường — cần đo]; 6 service startup có overhead. Máy host kiểm chứng có Node24.13 và pnpm10.33; lockfile tạo bằng pnpm10 format9 và đã cài frozen thành công bằng pnpm11.20.0 trong Docker Node22.

```powershell
Copy-Item .env.example .env
# Đặt JWT_SECRET và INTERNAL_TOKEN riêng ≥32 ký tự; không dùng credentials nguồn.
docker compose config --quiet
docker compose up -d --build
docker compose ps
pnpm install --frozen-lockfile
pnpm smoke
```

| Process        | Local URL / DB          | Ghi chú                                                                        |
| -------------- | ----------------------- | ------------------------------------------------------------------------------ |
| gateway        | :3000                   | /health, /api/{identity,catalog,workforce,booking,payment,notification}/health |
| admin / client | :5173 / :5174           | Hiện trang trạng thái                                                          |
| services       | 3101..3106 trong Docker | Không publish host; dev chạy terminal riêng                                    |
| Postgres       | 127.0.0.1:55432         | *_db, app user *_app với password *_local; migration spa_admin                 |
| Redis          | 127.0.0.1:56379         | Dev container key prefix spa.*, queue theo consumer                            |
| mock           | 127.0.0.1:4010          | Chạy pnpm mock, trả examples; không test stateful                              |

Từ host dev, set DB_HOST=localhost, DB_PORT=55432, DB_NAME=booking_db, DB_USER=booking_app, DB_PASSWORD=booking_local; REDIS_HOST=localhost,REDIS_PORT=56379. DB_MIGRATION_USER=spa_admin/DB_MIGRATION_PASSWORD từ .env chỉ cho migration CLI, không runtime. Set SERVICE URL host theo port310x khi chạy service trên host; gateway mặc định các URL localhost.

`docker compose up -d postgres redis`; `pnpm build`; terminal1 `pnpm dev` (Vite/gateway live, backend compiler watch); terminal2..7 chạy `pnpm --filter @spa/<name>-service start`. Compiler watch không tự restart node backend, restart terminal sau build. Có thể chạy chỉ service mình và `pnpm mock`; set downstream adapter base=http://localhost:4010/api/<domain> (internal paths cùng mock, production Docker internal URL không prefix). Backend owner sẽ tạo config adapter trong thư mục mình theo tên `IDENTITY_URL`, `CATALOG_URL`, `WORKFORCE_URL`, `MOCK_DEPENDENCIES=false` mặc định. Không triển khai mock route trong business runtime.

## 2. Môi trường và migration/seed

| Variable                                                               | Chủ sở hữu / hiệu lực                                                            |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| PORT, DB_HOST/PORT/NAME/USER/PASSWORD, REDIS_HOST/PORT                 | Hạ tầng mọi service; scaffold health chưa kết nối DB/Redis                       |
| JWT_SECRET, INTERNAL_TOKEN                                             | Member-1 auth/internal; trong skeleton chỉ truyền cấu hình, guard được làm tuần1 |
| MAIL_MODE, SMTP_HOST/PORT/SECURE/USER/PASSWORD, MAIL_FROM_ADDRESS/NAME | Chỉ notification nhận cấu hình SMTP; mặc định log khi không cấu hình gửi thật    |
| VNPAY_TMN_CODE/HASH_SECRET                                             | Chỉ giữ trong `.env` chuẩn bị P1; không truyền vào service/container ở P0        |
| CLOUDINARY_CLOUD_NAME/API_KEY/SECRET                                   | Chỉ giữ trong `.env` chuẩn bị upload P1; không truyền vào service/container P0   |

Init DB chỉ chạy khi volume trống. Thêm/sửa init không tác động volume cũ; dùng migration thay vì xóa DB. `docker compose down` giữ volume; `down -v` xóa dữ liệu, không chạy tự động. DB app grants chỉ phủ bảng do migration role spa_admin tạo; migrations phải tạo schema policy rõ ràng và grant khi cần. Init fixture credentials chỉ dùng loopback dev.

Từ root, gọi trực tiếp `pnpm --filter @spa/identity-service db:migrate`/`pnpm --filter @spa/identity-service db:seed` với credential đã cấu hình trong terminal. Các service khác do owner bổ sung script trong package riêng. Khi setup cả stack, chạy riêng từng service theo thứ tự identity→catalog→workforce→booking→payment/notification với DB/credential đúng owner; xem README identity cho SQL review, seed local và recovery. Không migration tự chạy từ mọi instance API; migration job một lần. Seed idempotent deterministic, chỉ INSERT/UPSERT có scope local, không dùng seed nguồn trực tiếp.

### Fixture đích bắt buộc (chưa tồn tại runtime)

| Kind                          | ID cố định / giá trị                                                                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tenant A / B / suspended C    | 10000000-0000-4000-8000-000000000001 / ...0002 / ...0003                                                                                                                        |
| branch A1 / A2 / B1           | 20000000-0000-4000-8000-000000000001 / ...0002 / ...0003                                                                                                                        |
| customer / walk-in            | 30000000-0000-4000-8000-000000000001 / ...0002                                                                                                                                  |
| service massage / chăm sóc da | 40000000-0000-4000-8000-000000000001 / ...0002; 60m500000 / 45m300000                                                                                                           |
| staff A1 / staff dispatch     | 50000000-0000-4000-8000-000000000001 / ...0002; rate.10/null                                                                                                                    |
| resource room / device        | 60000000-0000-4000-8000-000000000001 / ...0002; đủ requirements                                                                                                                 |
| tài khoản user                | 90000000-0000-4000-8000-000000000001..0008 cho SA, TO-A, BM-A1, RC-A1, ST-A1, CU, TO-B, ST-dispatch; phân biệt staff profile ID và user ID                                      |
| email/password local          | superadmin@spasaas.vn, owner@annhien.vn, manager.q1@annhien.vn, letan.q1@annhien.vn, ktv.lan@annhien.vn, khach@example.com, owner@lotus.vn, ktv.dispatch@annhien.vn; Matkhau123 |

Seed lấy D=today(VN)+1, D+1; mở09:00–18:00, ca09:00–18:00, ngày nghỉ D+2. Publish catalog/workforce cho D,D+1 sau seed; không dùng ngày ví dụ2026-11-16 để demo lâu dài. Tenant tax.08/cancel2h. Một resource chung cho hai dịch vụ để test concurrency. BM/RC A1 không xem A2; ST dispatch homeA1, ca tạiA2 không chồngA1. Source emails/password mô phỏng theo README, ID/date thiết kế mới [đã chốt].

## 3. Kiểm thử độc lập

| Owner/service | Unit với fake port              | Integration thật                                                                | Consumer/mock                                                          |
| ------------- | ------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| identity      | portal/throttle/rotation        | DB token/hash/self access; RLS hoặc explicit identity filters                   | Mock directory/context cho service khác                                |
| catalog       | giờ/nghỉ/giá/requirements       | tenant FK/RLS/publish bất biến                                                  | Fake identity context; snapshot examples                               |
| workforce     | shift/dispatch/rate/adjustment  | exclusion shift liên branch; RLS; inbox/commission                              | Replay item-completed5 lần                                             |
| booking       | planner/state machine/time2h    | 100 cặp race hold/quầy, constraint mọi resource, reschedule rollback/RLS/outbox | HTTP catalog/workforce/identity mock; không cần producer thật          |
| payment       | VAT/zero/amountDue              | completed replay, unique invoice, 2 cashier keys concurrently                   | Inject completed envelope từ events.md                                 |
| notification  | templates/time/reminder/version | inbox, scheduler persistence, mocked SMTP lỗi/timeout                           | Replay created/rescheduled/cancelled out-of-order, không cần SMTP thật |
| hai web       | typed adapters/form/time/error  | E2E với gateway sau ngày6                                                       | Mock examples cho happy/401/403/409/503                                |

Identity và shared session hiện dùng Node test runner có sẵn cùng browser verification, không thêm dependency framework; các service khác có thể chọn Jest theo nguồn, component web có thể thêm Vitest khi cần. Owner thêm tests vào own package; root pnpm test đã gọi test từng package có script test, CI thêm acceptance identity trên PostgreSQL/Redis. Dùng Postgres*_test DB và runtime role non-superuser; không test RLS bằng spa_admin. Không dùng cùng test UUID prefix giữa suite. Scaffold tests khác test nghiệp vụ; không tuyên bố coverage nghiệp vụ khi chỉ health pass.

## 4. Kịch bản tích hợp và điều kiện đạt

| ID / owner                | Chuỗi kiểm thử                                                                | Kết quả mong đợi                                                                          |
| ------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| IT01 / Member-1           | Login ADMIN/CUSTOMER sai cổng, refresh replay, disable account/suspended seed | Generic401/429 đúng code; session cũ mất quyền ở live check; không lộ tenant khác         |
| IT02 / Member-2           | Master→publish catalog; sửa master sau publish; ngày nghỉ                     | Snapshot ngày đã publish không đổi; ngày mới dùng giá mới; holiday slots=[]               |
| IT03 / Member-3           | Dispatch KTV A1 sang A2, ca chồng, publish rồi sửa                            | Ca chồng409; nhận branch không sửa staff gốc; ngày publish không sửa được                 |
| IT04 / Member-4           | CU slots→hold→confirm; RC tranh chỗ; TTL hết nhưng cleanup dừng               | Chỉ1 thành công mỗi conflict; stale hold không chiếm; unknown owner404; giá giữ theo hold |
| IT05 / Member-4           | Check-in→item IN_PROGRESS→DONE→checkout                                       | Item.done event1 lần; chưaDONE checkout409; cuối cùng COMPLETED+outbox, HTTP202           |
| IT06 / Member-5           | Completed→invoice→cashier2 lần, cả key giống/khác                             | Một invoice, một settlement;500000 + VAT40000 =540000; paidAt có; không sinh tiền thứ2    |
| IT07 / Member-3           | Item.done duplicate/out-of-order                                              | Hoa hồng50000 một lần; rate0→0; adjust10000/reverse10000 đúng F21                         |
| IT08 / Member-5           | Created→rescheduled→cancelled/reordered; SMTP tắt                             | Email/log/retry đúng, reminder cũ bị supersede; SMTP timeout không hứa exactly-once       |
| IT09 / Member-1 điều phối | Dừng Redis sau commit booking, khởi lại và replay outbox                      | Không mất invoice/commission/email request; không nhân đôi DB side effects                |
| IT10 / cả nhóm            | CU/RC/BM/ST/TO tenantA đoán ID tenantB, internal qua gateway                  | Không leak/ghi dữ liệu; /internal404, DB app connect DB khác bị từ chối                   |
| IT11 / Member-4           | Đổi lịch sang slot bận hoặc ngày chưa publish                                 | 409, lịch/chỗ cũ còn nguyên; boundary còn đúng2h cho phép,1h59 chặn                       |
| IT12 / Member-5           | zero-total invoice; hai completed payload khác cùng appointment               | Zero→PAID không tx0; payload mâu thuẫn quarantine, không sửa hóa đơn cũ                   |

Contract1.0.1 đã chốt trước ngày1; ngày1 onboarding và kiểm tra contract/mock; ngày2–5 dev độc lập + contract tests (không đợi API thật). Ngày6 Member-1 điều phối integration, Member-4 phụ trách flow booking; từng owner chịu lỗi service mình. Ngày7 chạy regression/failure/demo. Không dồn lần thử contract đầu tiên tới ngày6. Gate P0: tất cả IT01–12 xanh, hai web không mock khi demo; không có event DLQ chưa xử lý; DB grants/RLS đã test.

### 4.1. Case nghiệm thu ADR14 — phải bổ sung vào IT01/IT10 và test owner

Các dòng sau là AC/test vectors cho triển khai, chưa phải test runtime đã chạy.

| Nhóm / owner       | Tình huống                                                                             | Kết quả bắt buộc                                                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Lookup / M1+M4     | Phone chính xác của khách branch mình, branch khác, tenant khác hoặc chưa có giao dịch | RC/BM đúng scope tra được profile tối thiểu; chỉ id/fullName/phone, email=null; không healthNotes/lịch sử nơi khác                               |
| Lookup / M1+M4     | Tên hoặc một phần phone của khách ngoài branch                                         | Không quét identity global; phone không đúng định dạng bị reject; tên chỉ local branch                                                           |
| Lookup / M1+M4     | Nhiều profile cùng phone                                                               | Danh sách phân trang theo contract, không tự chọn/gộp; customerId vẫn là ID được chọn                                                            |
| Isolation / M4+M5  | Lấy ID từ lookup rồi đọc appointment/invoice tenant hoặc branch khác                   | 404 theo ownership; lookup không mở rộng quyền giao dịch                                                                                         |
| Register / M1      | Email mới, phone khớp 0/1/n profile walk-in hoặc registered                            | User/profile mới; các profile cũ giữ user_id/customer_id và lịch sử nguyên vẹn                                                                   |
| Register / M1      | Email đã tồn tại; gửi claimProfileId/oldCustomerId                                     | Email trùng409; unknown input400; không claim/relink ngầm                                                                                        |
| History / M1+M4+M5 | Đăng nhập tài khoản vừa tạo rồi xem lịch/invoice                                       | Chỉ customerId mới, không query/merge lịch sử theo phone; quầy vẫn thấy giao dịch cũ theo scope                                                  |
| Suspended / M1+all | TO login, staff login/refresh/token cũ, CUSTOMER đọc lịch cũ/đặt/đổi mới               | Theo guard P0: TO login không ghi master/booking; staff bị chặn; khách đọc own history nhưng không đặt/đổi mới. Không tự thêm API billing/unlock |

## 5. Tuần2: review và báo cáo

Phân công báo cáo/review/demo của từng Member nằm trong `_planning/task-breakdown.md` và sẽ chuyển thành issue sau khi chủ project chốt GitHub; không nhân bản task trong docs.

Ngày8–9 cross-review security/data/contracts; ngày10–11 sửa lỗi và evidence; ngày12 ghép báo cáo/slide; ngày13 tổng duyệt; ngày14 buffer/bảo vệ [đã chốt — lịch tương đối, chưa gán ngày bắt đầu]. Mỗi người có1 phần báo cáo + ít nhất1 PR review +1 phần demo, không đặt toàn bộ tài liệu lên leader.

Kịch bản demo8–10phút: bật stack health→2 tenant→TO/BM cấu hình/publish→CU đặt→RC check-in→ST DONE→commission→RC checkout invoice540000→cash paid→CU xem history/invoice→email log→thử tenantB và replay event. Chuẩn bị log mode nếu SMTP sandbox lỗi; ghi rõ log không phải email thật.

## 6. Troubleshooting

- Docker npipe/daemon: mở Docker Desktop Linux engine; nếu sandbox denied cần quyền thực thi Docker, không sửa source hoặc tắt isolation.
- pnpm network/store: dùng quyền network cần thiết hoặc store local; không sửa dependency cho “cài cho xong”. Nếu host pnpm10 dùng `pnpm --config.manage-package-manager-versions=false ...`, production build vẫn pin pnpm11.
- 503 gateway: kiểm container health/port, không thay bằng response giả; chỉ /health là liveness, DB readiness được bổ sung khi triển khai.
- 409 PLANNING_DAY_NOT_PUBLISHED: publish cả catalog và workforce ngày đó; không skip validation.
- Invoice processing>30s: kiểm outbox/queue/inbox/DLQ; không tạo invoice tay từ FE.
- Init role/table permission: volume cũ không chạy init mới, phải migration/grants; không xóa volume để che lỗi.

## 7. Tự rà soát trước bàn giao

| Câu hỏi                   | Kết luận thiết kế / kiểm tra                                                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nghiệp vụ bỏ sót?         | 98/98 FR có owner và P0/P1/P2; NFR01–12 có cách xử lý. Không coi P1/P2 là đã hoàn thành                                                               |
| Vòng phụ thuộc/conflict?  | HTTP DAG + event1 chiều; root/router/lockfile Member-1; từng service/feature/contract một writer; không cross-DB FK                                   |
| Tải công việc?            | Planning35 task,5 người×7 ngày×6h=210h; 42h/người là giả định để cân bằng vì chưa có cam kết giờ thực tế; không nói đủ năng lực trước khi nhóm review |
| Thiếu/mâu thuẫn contract? | Các endpoint P0/schema/roles/events được validate; model/event/rule cùng tên. P1 không có contract triển khai, không được tự thêm                     |
| Chạy/test độc lập?        | Mỗi service có health/build độc lập và mock examples; kế hoạch fake ports/DB test/consumer injection đã nêu. Business tests chưa được viết/chạy       |
| Nguồn/đề xuất?            | FR có nguồn; thay đổi so với nguồn được ghi lý do và nhãn [đã chốt] cho baseline1.0.1; không còn quyết định chờ duyệt và không hứa đã implement       |

## 8. Kết quả kiểm chứng thực tế

Kiểm chứng ngày2026-11-15 (Asia/Saigon), chỉ trên bộ khung hiện tại. Baseline 1.0.0 đã đóng băng: cả6 OpenAPI đồng nhất version/ngày khóa; không còn nhãn đề xuất chưa xử lý. Kiểm tra lại35 task xác nhận CSV khớp Markdown, không có vòng phụ thuộc và không có phụ thuộc người khác trong ngày1–5. Hai API lookup nội bộ mới có ví dụ mock; tỷ lệ hoa hồng nội bộ được loại khỏi DTO public. Generated types đã được sinh lại, typecheck/build và test mock/gateway đều PASS. Cache contract theo dõi cả docs/scripts để không dùng lại type cũ khi hợp đồng thay đổi.

| Kiểm tra                                                        | Kết quả thực tế                                                                                                                                     |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`                                             | PASS sau format toàn bộ file được quản lý                                                                                                           |
| `pnpm check:contracts`                                          | PASS6 OpenAPI,81 paths/96 operations; response/request examples; JSON Schema event, ví dụ và negative case                                          |
| `pnpm check:boundaries`                                         | PASS, không cross-service import trong source scaffold                                                                                              |
| `pnpm typecheck`, `pnpm build`                                  | PASS10 workspace packages;6 generated transport d.ts có entrypoint import type                                                                      |
| `pnpm test`                                                     | PASS2 test scaffold: mock success/error selection; gateway routing/internal/encoded internal block, identity-header spoof, CORS và upstream failure |
| `docker compose config --quiet`, `docker compose up -d --build` | PASS; install frozen pnpm11.20.0 + Node22 Linux;11 container chạy,6 nghiệp vụ healthy                                                               |
| `pnpm smoke`                                                    | PASS9 HTTP targets: gateway,6 service health,2 web                                                                                                  |
| PostgreSQL runtime roles                                        | 6 DB/6 user riêng; mỗi app rolsuper=false,rolbypassrls=false; identity_app không CREATE schema; kết nối identity_app→booking_db bị từ chối CONNECT  |
| Kiểm kê nguồn/scope/planning                                    | 391 file nguồn được theo dõi hash không đổi;98 FR duy nhất khớp nguồn;35 task CSV đúng cột, không phụ thuộc vòng;42h/Member theo giả định6h/ngày    |
| Event/source links                                              | Event example qua JSON Schema validation;0 đường dẫn nguồn bị hỏng trong docs                                                                       |

Chưa kiểm chứng nghiệp vụ IT01–12 vì chưa được phép viết code nghiệp vụ trong giai đoạn chuẩn bị. Chưa gửi SMTP/VNPay/Cloudinary thật, chưa có RLS trên bảng nghiệp vụ vì bảng chưa được triển khai; kiểm tra DB role/grant không thay thế test RLS. Hai web hiện là trang trạng thái, không gọi chúng là giao diện nghiệp vụ đã hoàn thành. CODEOWNERS còn comment Member-N, phải gán handle thật trước enforce review. Stack được giữ chạy local để chủ project xem, không push/tạo issue/Project GitHub.

## 9. Vận hành khi thay đổi DB — ADR13

Quy trình phân loại/quyền sửa/điều kiện merge và recovery ở `CONTRIBUTING.md` mục **Thay đổi database khi triển khai**. Mục này chỉ quy định cách chạy và bằng chứng; không tạo quy tắc nghiệp vụ hoặc migration thật. Không chạy ví dụ backup/restore nếu chưa có nhu cầu trên DB đã xác định.

### CLI từng service khi bắt đầu làm nghiệp vụ

Mỗi owner phải tạo DataSource tại `services/<name>-service/src/infrastructure/database/data-source.ts`, migration/seed trong thư mục cùng service; entity/record/migration glob chỉ trỏ service mình. Không trỏ workspace root hoặc đồng thời nạp cả src.ts và dist.js gây lặp migration. Domain entity thuần TypeScript không mặc nhiên là ORM entity. Migrate/revert dùng credential DB_MIGRATION_*; API dùng DB_USER/PASSWORD runtime. Theo cấu hình `synchronize:false`, `migrationsRun:false`, mode `each` đã chốt tại CONTRIBUTING.

| Script package bắt buộc | Hành vi phải có                                                                                 | Trạng thái hiện tại                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `db:show`               | Hiện đúng database/service/commit và applied/pending migration; không sửa DB                    | Identity đã có; các service khác do owner bổ sung                        |
| `db:migrate`            | Build/load đúng migration của service; chạy pending một lần, mode each; fail có exit code khác0 | Identity đã có; gọi trực tiếp script package qua pnpm --filter           |
| `db:revert`             | Chỉ undo migration cuối của DB mình nếu kế hoạch down cho phép; không tự revert toàn stack      | Identity đã có guard chặn down khi đã có dữ liệu                         |
| `db:seed`               | Fixture demo có chế độ môi trường và idempotent; không thay backfill/repair                     | Identity đã có seed local idempotent; không tự reset dữ liệu khi upgrade |

Sau khi owner đã thêm các script trên, ví dụ gọi từ root: `pnpm --filter @spa/booking-service db:show`, rồi `db:migrate`, rồi `db:show`. Không dùng lệnh root để migrate toàn bộ6 DB khi chỉ sửa booking. Member-1 chỉ điều phối lần setup toàn stack hoặc thay đổi DB3; không giữ bộ đếm schema chung.

Mỗi DB chỉ có một migration runner trong thời gian rollout; CI/service owner điều phối bằng lock trong runner giữ suốt lần chạy hoặc một job serial duy nhất. Không lấy advisory lock ở một lệnh psql rồi để session kết thúc trước khi CLI khác chạy. API/worker không tự migrate khi khởi động. Kiểm đúng `current_database()/current_user` trước chạy; không để DB test/dev trỏ cùng DB demo.

### Backup và restore-test có dữ liệu cần giữ

Ví dụ **chỉ cho booking_db local**; chạy từng bước, dừng nếu có lỗi, không đưa secret/dump vào PR. Đổi service phải đổi nhất quán DB/file/process liên quan, không lấy backup cả monolith thay backup service. Các lệnh dưới chưa được thực hiện ở giai đoạn tài liệu.

```powershell
$backupStamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$backupName = "booking-before-change-$backupStamp.dump"
docker compose exec -T postgres psql -U spa_admin -d booking_db -c 'SELECT current_database(), current_user'
docker compose exec -T postgres pg_dump -U spa_admin -d booking_db -Fc -f "/tmp/$backupName"
if ($LASTEXITCODE -ne 0) { throw 'Backup failed; do not migrate' }
New-Item -ItemType Directory -Force .backups | Out-Null
docker compose cp "postgres:/tmp/$backupName" ".backups/$backupName"
if ($LASTEXITCODE -ne 0) { throw 'Copy backup failed; do not migrate' }

# Restore vào DB mới tên riêng, không restore đè booking_db.
$restoreDb = "booking_restore_check_$backupStamp"
docker compose cp ".backups/$backupName" "postgres:/tmp/$backupName"
if ($LASTEXITCODE -ne 0) { throw 'Copy restore input failed' }
docker compose exec -T postgres sh -ec "createdb -U spa_admin $restoreDb; psql -v ON_ERROR_STOP=1 -U spa_admin -d postgres -c 'REVOKE CONNECT ON DATABASE $restoreDb FROM PUBLIC'; pg_restore --exit-on-error --no-owner -U spa_admin -d $restoreDb /tmp/$backupName"
if ($LASTEXITCODE -ne 0) { throw 'Restore test failed; stop rollout' }
```

DB restore-test chứa dữ liệu nhạy cảm như DB gốc: revoke PUBLIC CONNECT, chỉ cấp role kiểm chứng cần thiết, không cho app đang chạy trỏ vào DB này. Kiểm row counts, business totals, FK/check/index, RLS/policies/grants và test đọc/ghi bằng runtime role trên bản restore; `pg_restore --list` hoặc file dump tồn tại chưa chứng minh restore hoạt động. Mọi cleanup DB test/backup là bước riêng có target rõ, không kèm auto-drop volume trong script migrate. `.backups/` bị loại khỏi Git, Docker context và formatter; không xóa bản backup trước khi hết cửa sổ recovery.

### Thứ tự triển khai và xử lý lỗi

| Bước                              | Thực hiện / bằng chứng                                                                                                                                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trước chạy                        | PR DB1/2/3 và commit đã review; show pending đúng; schema model/SQL/backfill/timeout/recovery đầy đủ; DB đích xác nhận; backup + restore-test khi cần; biết version app/worker hiện tại                                                                 |
| Maintenance nếu không tương thích | Dừng riêng API và worker ghi vào DB service đó; giữ outbox/inbox/job để replay, không xóa Redis hoặc dọn queue nhằm che lỗi; service khác dùng contract cũ tiếp tục nếu có thể                                                                          |
| Upgrade                           | Một runner; migration transactional hoặc nontransactional đúng kế hoạch; backfill có checkpoint; kiểm pending/history và dữ liệu sau từng phase                                                                                                         |
| Sau chạy                          | Start version tương thích; runtime grants/RLS/uniques/concurrency; so row counts/tổng tiền; test event cũ/DLQ/replay, downstream effect đúng một lần; smoke qua gateway                                                                                 |
| Khi lỗi                           | Dừng rollout; lưu trạng thái migration/history/DDL/index/log đã chạy, không log secret. Atomic rollback phải xác nhận; partial nontransactional phải review repair/recovery trước retry. Không fake history, không sửa file đã merge, không tự reset DB |
| Recovery                          | Chọn rollback code/schema tương thích, forward-fix hoặc restore theo kế hoạch. Đối soát write mới và event đã tới service khác trước mở lại; không tự revert DB producer rồi để consumer giữ tiền/hoa hồng đã ghi như thể chưa có gì                    |

### Checklist kiểm chứng cho người code

- Fresh schema apply toàn chuỗi; upgrade schema cũ có fixture dữ liệu biên; đúng migration history, không chạy nhầm service/DB.
- Nếu down lossless: up→down→up trên DB test và kiểm dữ liệu, không chỉ kiểm bảng tồn tại. Nếu lossy: test forward-fix/restore và điều kiện down fail rõ.
- Backfill chạy lại hoặc tiếp tục sau lỗi không nhân đôi row/tiền, không thay snapshot đã publish; không đổi định nghĩa tenant/customer/branch.
- Runtime user không bypass RLS, không UPDATE/DELETE append-only, không truy DB service khác. Test concurrency/idempotency vẫn xanh sau đổi index/constraint.
- PR ghi kết quả thật. Các kiểm tra này là yêu cầu cho migration nghiệp vụ sẽ viết, chưa được chạy với schema nghiệp vụ ở scaffold hiện tại.

## 10. Tích hợp và kiểm chứng local

Code nền để kiểm chứng: `develop` tại `e40f45e`; thay đổi tích hợp hiện giữ local, chưa commit. Không thay schema, API/event version hoặc phạm vi P0 trong đợt này.

### Chạy kiểm thử bằng API thật

```powershell
pnpm install --frozen-lockfile
pnpm format:check
pnpm check:contracts
pnpm check:boundaries
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:stack
```

`test:integration` chạy test từng service trên PostgreSQL 16/Redis 7 dùng một lần, gồm RLS/grants, transaction, concurrency và worker. `test:stack` build rồi dựng cả sáu process service, gateway, hai Vite web và PostgreSQL/Redis cô lập. Runner dùng migration role riêng `NOSUPERUSER NOBYPASSRLS`, gọi migration/seed của từng service, kiểm seed catalog idempotent; runtime dùng role `*_app`. Các container ngẫu nhiên được dọn khi runner kết thúc. Không dùng DB hoặc volume demo.

Acceptance tại `scripts/stack-acceptance.test.mjs` gồm login/JWT, publish ca và catalog, khách hold/confirm, notification log, RBAC/internal gateway, DONE/checkout trong lúc Redis bị pause rồi phục hồi, thanh toán đồng thời cùng/khác key, replay qua job ID mới, đổi/hủy lịch và rate snapshot `0.0003` đi xuyên các consumer. Đọc SQL giữa nhiều DB chỉ nằm trong test inspector, không thuộc code nghiệp vụ. Test dùng chung trạng thái và phải chạy cả file trên DB mới.

Giữ stack host để kiểm tra UI:

```powershell
pnpm stack:serve
```

Admin `http://localhost:13173`, client `http://localhost:13174`, gateway `http://127.0.0.1:13000`. Ctrl+C dừng runner và dọn container của chính lượt chạy. Khởi động lại tạo DB mới; ngày phục vụ được tính tương đối theo giờ Việt Nam. Không chạy hai runner `--serve` cùng cổng.

### Chạy toàn bộ bằng Docker Compose

```powershell
pnpm stack:docker
```

Runner `scripts/compose-local.mjs` tạo project tên `spa-verify-<random>`, volume riêng và file cấu hình có secret ngẫu nhiên trong thư mục tạm. Runner build image Node 22/pnpm theo repo, bật PostgreSQL/Redis, in SQL preview, chạy migration với credential riêng, seed identity/catalog, khởi động đủ service/web và chạy cùng acceptance qua gateway. `MAIL_MODE=log`, không gửi email ra bên ngoài. Runtime không được truyền migration password.

Cổng: admin5173, client5174, gateway3000, PostgreSQL55432, Redis56379. Cần cổng trống; runner không dừng project khác để chiếm cổng. Sau khi thành công, stack được giữ chạy. Output ghi project và đường dẫn `commands.txt`; file này chứa lệnh Compose với đúng `--project-name`, `--env-file` và override để xem `ps`. Dùng cùng phần tiền tố lệnh để chạy `logs` hoặc `stop`. Không dùng Compose mặc định vì đó là project khác. Khi lỗi, project được giữ lại để xem log; không xóa volume tự động.

Mỗi lần `stack:docker` tạo project mới, không phải lệnh upgrade DB có sẵn. Với DB demo/shared đã có dữ liệu phải theo ADR13 và runner được chỉ định; không thay thế quy trình đó bằng script test này.

### Kiểm thử giao diện bằng Edge thật

Playwright chỉ cần cho lượt browser; có thể cài trong thư mục tạm để không đổi dependency ứng dụng:

```powershell
npm install --prefix "$env:TEMP/spa-browser-tests" playwright@1.58.2 --no-package-lock
$env:PLAYWRIGHT_MODULE = "$env:TEMP/spa-browser-tests/node_modules/playwright/index.mjs"
pnpm test:browser
```

Mặc định kiểm stack host13173/13174. Để kiểm build Nginx trong Docker:

```powershell
$env:STACK_ADMIN_URL = 'http://localhost:5173'
$env:STACK_CLIENT_URL = 'http://localhost:5174'
pnpm test:browser
```

Cần Microsoft Edge đã cài. Script không mock API: guest xem danh mục, kiểm layout390px/redirect/validation, khách đặt lịch, lễ tân check-in → bắt đầu → hoàn tất → checkout → thu540.000đ, kiểm trang owner/staff và hóa đơn khách. Script bắt `pageerror`; ảnh và JSON nằm ở `test-results/browser/` (gitignored). Script tạo lịch/giao dịch test nên chỉ chạy với stack cô lập vừa dựng. Có thể chạy lại khi còn slot, nhưng để kiểm tra độc lập nên tạo stack mới.

Tài khoản fixture: `owner@annhien.vn`, `manager.q1@annhien.vn`, `letan.q1@annhien.vn`, `ktv.lan@annhien.vn`; cổng khách `khach@example.com`. Mật khẩu fixture local `Matkhau123` theo seed; không dùng cho tài khoản thật.

### Lỗi đã sửa và phạm vi bằng chứng

- Test migration booking/catalog trước đây gọi file `.bin/typeorm` trực tiếp nên không chạy trên Windows. Test nay dùng `process.execPath` và `require.resolve('typeorm/cli.js')`; giữ nguyên migration đã merge.
- Payment/notification kiểm `rate / 0.0001` bằng phép chia số thực, từ chối rate hợp lệ như `0.0003`. Parser nay kiểm decimal round-trip; mỗi consumer có test đủ10.001 rate và vẫn từ chối rate vượt4 chữ số. Validator đối chiếu JSON Schema dùng `multipleOfPrecision` để tránh lặp lại lỗi số thực của runtime.
- `.env.example` dùng mail log mặc định để demo chạy được khi chưa cấu hình SMTP. Không đổi event hoặc quy tắc gửi email P0.
- Bằng chứng SMTP trong đợt này là enqueue/dispatcher/log/retry trong môi trường test, không phải email đã được phát tới hộp thư thật. VNPay/Cloudinary ngoài P0. UI smoke bao phủ các luồng đã liệt kê, không chứng minh mọi tổ hợp trình duyệt/thiết bị hoặc mọi thao tác quản trị.
- Bộ test service và acceptance bổ sung cho nhau; không gọi kết quả health hoặc một lượt happy path là toàn bộ IT01–12 đã nghiệm thu. Phiên review/test độc lập của chủ project vẫn thực hiện sau khi bàn giao local diff.

### Kết quả đợt kiểm chứng 2026-11-29

| Kiểm tra                                                              | Kết quả                                                                                            |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Install frozen                                                        | PASS; host Node24.13.0/pnpm10.33.0, image build dùng Node22/pnpm11.20.0                            |
| Format / contracts / boundaries / typecheck / build / diff whitespace | PASS                                                                                               |
| `pnpm test` trên host                                                 | 502/502, không skip                                                                                |
| `pnpm test` trong image Node22/pnpm11.20.0, `NODE_ENV=test`           | 502/502, container exitCode0                                                                       |
| `pnpm test:integration`                                               | 155/155 PostgreSQL16/Redis7, không skip                                                            |
| `pnpm test:stack`                                                     | 10/10, sáu service + gateway + hai web thật, DB/queue cô lập                                       |
| `pnpm stack:docker` acceptance                                        | 10/10, image Node22, sáu service runtime healthy                                                   |
| Browser smoke Edge headless                                           | 8/8 nhóm tình huống trên cả Vite và Docker/Nginx; không có pageerror                               |
| Rate regression                                                       | Parser cũ thất bại với0.0003; bản sửa đạt toàn bộ10.001 rate ở cả hai consumer và ca xuyên service |

Một lượt chạy unit song song với cả build/integration gặp3 component test vượt timeout5s. Sau khi các tác vụ nặng kết thúc, chạy lại nguyên `pnpm test` đạt502/502 mà không tăng timeout hoặc đổi assertion. Nên chạy các gate theo thứ tự ở trên trên máy local giới hạn tài nguyên.

Stack Docker bàn giao local: project `spa-verify-f3c17176`, admin5173/client5174/gateway3000. File lệnh quản lý của lượt này: `C:/Users/thanh/AppData/Local/Temp/spa-compose-y3Rh0s/commands.txt` (secret chỉ ở file env cạnh đó, không nằm trong Git). Stack host dùng để test đã dừng và container dùng một lần đã dọn. Hai project Docker thử trước đó đã dừng, volume được giữ nguyên.

Ảnh kiểm chứng và kết quả UI: `test-results/browser/result.json`, `01-public-catalog.png` đến `09-customer-invoices.png`. Log chạy local lưu trong thư mục tạm; các artifact không được commit. Phiên CLI kiểm tra tiếp theo cần dùng cùng working tree có các thay đổi chưa commit; `develop` commit gốc một mình chưa chứa bản sửa này.

### Kiểm chứng bổ sung quản trị tenant

Khi đang dùng stack 131xx, có thể tạo stack kiểm thử độc lập mà không dừng hoặc xóa dữ liệu lượt cũ:

```powershell
$env:STACK_GATEWAY_PORT = '13200'
$env:STACK_ADMIN_PORT = '13273'
$env:STACK_CLIENT_PORT = '13274'
pnpm stack:serve
```

Runner kiểm tra các cổng trước khi tạo container, từ chối nếu bị chiếm để không vô tình chạy acceptance vào stack khác. Cổng mặc định vẫn là 13000/13173/13174. Runner tự truyền `VITE_ADMIN_PORTAL_URL` cho web; khi tự chạy bằng `pnpm dev`, có thể đặt biến Vite này để nút sau đăng ký tenant trỏ đúng cổng quản trị. Hai cặp local 5174→5173 và 13174→13173 được nhận diện khi không đặt biến.

Sau dòng `STACK_READY`, chạy lần lượt ở terminal khác (không chạy song song với build/unit nặng trên máy hạn chế tài nguyên):

```powershell
$env:PLAYWRIGHT_MODULE = "$env:TEMP/spa-browser-tests/node_modules/playwright/index.mjs"
$env:STACK_ADMIN_URL = 'http://localhost:13273'
$env:STACK_CLIENT_URL = 'http://localhost:13274'
pnpm test:browser
node scripts/platform-review-browser.mjs
node scripts/platform-browser.mjs
```

Test duyệt dùng ảnh minh họa local làm tài liệu fixture, không dùng giấy phép thật. Có thể đặt `PLATFORM_LEGAL_FIXTURE` cho script platform khi cần fixture riêng. Các script tạo dữ liệu kiểm thử và chỉ được chạy trên stack riêng. Ảnh/kết quả nằm tại `test-results/browser/review/` và `test-results/browser/platform/`.
