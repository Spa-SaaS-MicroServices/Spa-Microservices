# Quy ước làm việc nhóm

Đọc README → baseline → architecture → contract → phần UI/test liên quan. Không sửa project nguồn. Viết lại nghiệp vụ, không copy code.

## Git và review

- Giữ gitflow nhẹ nguồn: develop tích hợp/default, main bản ổn định; branch từ develop mới nhất, không push thẳng hai nhánh.
- Branch: `feat/booking/T-M4-D3-description`, `fix/catalog/...`, `docs/contracts/...`, `chore/platform/...`.
- Commit Conventional Commits: `feat(booking): hoàn tất giữ chỗ (#N)`; scope identity/catalog/workforce/booking/payment/notification/admin/client/platform/contracts/docs.
- PR vào develop, `Closes #N` khi có issue thật; chưa có GitHub dùng task ID `_planning/`. Không dùng # giả. CI xanh + ít nhất 1 review; contract/migration/security cần owner chịu ảnh hưởng review.
- Squash merge PR nhỏ; rebase branch mình, không force-push branch chung. Main chỉ nhận develop cuối ngày7/tuần2 sau smoke.
- Không commit `_planning/`, `.env`, secret, dump DB. Trước push dùng `git check-ignore _planning/task-breakdown.csv` và kiểm tra staged files.

## Ownership và tránh conflict

| Người    | Backend                      | UI feature ở cả hai web | Shared                                                                                              |
| -------- | ---------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------- |
| Member-1 | identity-service             | auth                    | Gateway, app shell/router/lib HTTP, Docker, root config, CI, CODEOWNERS, packages/contracts tooling |
| Member-2 | catalog-service              | catalog                 | Contract catalog                                                                                    |
| Member-3 | workforce-service            | workforce               | Contract workforce                                                                                  |
| Member-4 | booking-service              | booking                 | Contract booking                                                                                    |
| Member-5 | payment/notification-service | checkout                | Contract payment/notification                                                                       |

Member-1 giữ router: ngày1 đăng ký route modules cố định, feature owner chỉ export route/component trong thư mục mình, không sửa App.tsx/root package/lockfile/compose. Thêm dependency qua PR owner platform. Mỗi contract file có đúng 1 writer; consumer đề nghị thay đổi và review. OpenAPI là source, không sửa generated d.ts tay. Không import code giữa service, kể cả shared-kernel nghiệp vụ.

## Migration và test

- Giữ `synchronize:false`, migration version riêng mỗi service; tên `<epochMs13>-description.ts`, class kết thúc bằng cùng timestamp13 chữ số (theo TypeORM và nguồn). Không dùng ngày14 chữ số `YYYYMMDDHHmmss`. Không sửa migration đã merge; `down()` phải mô tả đúng khả năng phục hồi dữ liệu, seed idempotent. Quy trình chi tiết tại mục **Thay đổi database khi triển khai** bên dưới.
- Runtime DB user NOBYPASSRLS, migration role riêng; review SQL/RLS/constraints. Không chạy reset DB người khác; không tự dùng docker compose down -v.
- Mỗi PR có test thực chất theo AC; booking concurrency, auth isolation, payment idempotency, event replay bắt buộc. Dữ liệu test UUID prefix khác nhau, DB test tách dev.
- Gates: install frozen → format:check → check:contracts → check:boundaries → typecheck → test → build. Hiện `pnpm test` chỉ test bộ khung; owner thêm test nghiệp vụ vào package và CI trước khi đóng task.
- Chạy service bằng mock dependency được; trước merge chạy cả test với Postgres/Redis thật cho repository/worker. Không dùng `--passWithNoTests` để tuyên bố nghiệp vụ đã test.

## Definition of Done

P0 AC đạt; API/event khớp contract; migration/seed/test đầy đủ; UI có loading/empty/error/forbidden; audit/isolation không thiếu; docs không lệch; review + CI xanh; tích hợp vào develop. Healthcheck xanh không đóng task nghiệp vụ.

## GitHub khi chủ project chốt

Chủ project đã chốt ngày 2026-11-15: organization `Spa-SaaS-MicroServices`, repo private `Spa-Microservices`, một Project triển khai P0. Cột Backlog → Ready → In Progress → In Review → Blocked → Done; fields Member, Service, Day, Priority, Estimate. Labels `service:booking`, `priority:P0`, `type:implementation|integration|docs`. Import CSV sau ánh xạ Member→login; từng issue body giữ description/AC/depends_on, project fields set sau khi tạo. Ghi map task ID→issue number để resolve phụ thuộc; không biến T-ID thành issue number. Có thể dùng `gh issue create --body-file` và `gh project item-add` sau khi biết org/repo/project; chỉ owner thực hiện khi được yêu cầu.

Mapping đã chốt: Member-1 `@thanhbinh1801`, Member-2 `@1Huy2409`, Member-3 `@DangHung1110`, Member-4 `@stillthethrone`, Member-5 `@icetruong`. Member-5 đang chờ nhận lời mời organization tại thời điểm thiết lập; task vẫn ghi owner, chỉ gán GitHub assignee khi tài khoản có quyền repo. CODEOWNERS chỉ có hiệu lực với owner có quyền write; required review cần cấu hình riêng theo khả năng của organization.

## Thay đổi so với nguồn

Nguồn: `D:/DUT/3. PBL6/Spa-SaaS/docs/01-quy-trinh-phat-trien-nhom.md`, `CLAUDE.md`, `.github/pull_request_template.md`, `.github/workflows/ci.yml`.

| Giữ/sửa                                                                                        | Lý do                                                |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Giữ develop/main, Conventional Commits, review ≥1, migrations review, RLS, update spec cùng PR | Vẫn phù hợp                                          |
| Prefix branch theo service, ownership theo thư mục, feature UI riêng                           | Năm người làm song song                              |
| shared-types nghiệp vụ → OpenAPI/event + generated transport types                             | Không nối service bằng import nội bộ                 |
| DB/migration chung → mỗi service một DB/user/version                                           | Cô lập schema và tránh tranh số migration            |
| Sprint2 tuần → tuần1 code, tuần2 review/báo cáo; Blocked >4 giờ cần xử lý                      | Theo deadline mới, dùng mock thay chờ API            |
| Không tuyên bố CI có lint/CD nếu chưa có; thêm boundary/contract gates                         | Phản ánh workflow chạy thật, local demo không cần CD |
| CODEOWNERS dùng login thật theo mapping chủ project đã chốt                                    | Owner cần quyền write trước khi yêu cầu review       |

## Baseline triển khai đã đóng băng

Baseline1.0.1 khóa2026-11-15; ngày1 đọc/kiểm chứng và bắt đầu code với mock, không tổ chức cổng chờ duyệt lại thiết kế. Không phụ thuộc task runtime của người khác ở ngày2–5. Member-1 điều phối phần chung, không là người phải viết toàn bộ contract trước khi các Member khác được code. Thay contract cần PR có review producer/consumer chịu ảnh hưởng, cập nhật version/changelog/docs/generated types/tests/task; P1/P2 cần mở scope trước.

## Thay đổi database khi triển khai

**[đã chốt — ADR13] Đóng băng baseline không có nghĩa cấm điều chỉnh DB nội bộ.** Phải giữ nghiệp vụ/invariant/API/event đã chốt; schema nội bộ được tiến hóa qua migration có review. Quy trình này là nguồn duy nhất về thay đổi DB; kiến trúc giữ mô hình dữ liệu hiện hành, tài liệu local giữ cách chạy/kiểm chứng. Không tạo một bản schema khác trong issue rồi để docs lệch code.

### 1. Phân loại trước khi sửa

| Loại                                     | Ví dụ / dấu hiệu                                                                                               | Được tiến hành và người review                                                                                                                                        | Tài liệu/version cần đổi                                                                                                                                                                      |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DB1 — nội bộ, giữ nguyên hành vi         | Thêm index; thêm cột nullable/private cache; đổi cấu trúc repository nhưng HTTP/event và kết quả không đổi     | Owner service viết migration/code/test trên branch của mình; ≥1 reviewer khác tác giả trước merge. Không cần mọi thành viên hoặc chủ project duyệt lại                | Cập nhật phần service trong mô hình DB, migration, seed/test nếu liên quan; không đổi OpenAPI/event version chỉ vì đổi DB                                                                     |
| DB2 — dữ liệu/invariant quan trọng       | Rename/drop/type cast, NOT NULL/UNIQUE/FK/CHECK, RLS/grant, backfill, occupancy/tiền/audit/snapshot            | Owner + review kỹ thuật của Member-1; owner service khác chỉ tham gia nếu bị ảnh hưởng. Chuẩn bị/kiểm thử độc lập trước, không tự chạy phá dữ liệu dùng chung         | Migration, đánh giá dữ liệu cũ/lock/thời gian, kế hoạch upgrade/recovery, mô hình DB; thêm ADR nếu đổi quyết định/invariant. Có thể vẫn giữ contract version nếu chứng minh hành vi không đổi |
| DB3 — ảnh hưởng ngoài service hoặc scope | Field public/event mới hoặc thay nghĩa; đổi ID/ownership; di chuyển bảng sang service khác; sửa rule nghiệp vụ | PR thiết kế trước code thay đổi; producer/consumer owners + Member-1 review. Dùng mock bản hợp đồng mới cho phần phụ thuộc; phần không ảnh hưởng tiếp tục bình thường | BR/ADR, mô hình dữ liệu, OpenAPI/event, ví dụ/generated types, integration tests và task; version contract theo mục6                                                                          |

Một thay đổi thuộc nhiều loại thì áp dụng loại nghiêm hơn. Cột không đổi tên vẫn là DB3 nếu đổi ý nghĩa/trạng thái/đơn vị tiền hoặc kết quả API. Thêm NOT NULL cũng không mặc định là DB1 dù TypeScript compile xanh. Không dùng SQL để vượt quy tắc P0: ví dụ `customer_profile.user_id NOT NULL` phá khách vãng lai B3, phải bị từ chối khi scope walk-in còn tồn tại.

### 2. Vòng lặp cho mỗi thay đổi

1. Ghi trong PR: service/FR/BR liên quan; schema trước→sau; lý do; loại DB1/2/3; dữ liệu nào đang tồn tại; tác động API/event/consumer/tenant/hiệu năng. Nếu chưa có issue, dùng TaskID đang làm, không tạo số issue giả.
2. Pull/rebase `develop`; kiểm tra migration mới nhất **của service mình**. Chọn epoch milliseconds13 chữ số duy nhất, lớn hơn mọi migration đã merge của service; class suffix khớp file. Các service khác có thể trùng timestamp vì DB/history riêng. Không dùng một bộ đếm migration toàn monorepo.
3. Cập nhật mô hình ở `docs/02-architecture.md`, entity/record, repository, DTO mapping, migration và test tương ứng. Member-1 là writer/merge coordinator cho file docs chung: owner gửi patch đúng mục service trong PR; không sửa model service khác hoặc đồng loạt format lại file chung trong branch riêng.
4. Viết `up()`/`down()`; đọc SQL nếu sinh bằng TypeORM, không coi diff tự sinh là quyết định nghiệp vụ. Xác định rollback code, rollback schema và khả năng phục hồi **dữ liệu** riêng biệt. Không viết down giả/no-op rồi gọi là reversible.
5. Kiểm thử DB sạch và DB cũ có fixture đại diện, gồm NULL/duplicate/tenant khác/row đang được tham chiếu. Chạy migration bằng role migration; chạy kiểm tra nghiệp vụ/RLS/grants bằng role runtime. Không cài/test trên source monolithic hoặc DB người khác.
6. PR nêu kết quả, row count/checksum hoặc tổng tiền trước/sau phù hợp; ghi thời gian/lock và điều kiện dừng. Review theo phân loại. Nếu đổi contract, consumer code theo mock trước; không chờ producer chạy thật.
7. Merge migration/code/docs cùng PR hoặc chuỗi PR expand→backfill→contract có liên kết rõ. Trên DB tích hợp, chỉ designated runner chạy commit đã review, một tiến trình migration/service; không tự chạy pending migration từ mọi replica API/worker.
8. Sau upgrade: xem history/pending, kiểm schema/grant/RLS, smoke/AC và reconciliation. Có lỗi thì dừng rollout service liên quan, áp recovery đã review; không reset volume hoặc sửa history để làm CI xanh.

### 3. Ma trận xử lý các ca thường gặp

| Ca                                                             | Quy tắc bắt buộc                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Thêm bảng/cột nullable/index                                   | Default chỉ khi đúng nghĩa; bảng tenant có FORCE RLS/policy và composite FK cùng tenant; public DTO/event vẫn map whitelist. Index phải có query/plan hoặc lý do constraint, không thêm theo cảm tính                                                                                                                                                                           |
| Thêm NOT NULL/default trên DB có dữ liệu                       | Thêm nullable trước → backfill có nguồn xác định → kiểm NULL=0 → mới NOT NULL. Không lấy default0/chuỗi rỗng để che dữ liệu thiếu; default cho row mới không chứng minh row cũ hợp lệ                                                                                                                                                                                           |
| Rename/drop cột hoặc đổi type                                  | Mặc định expand→code đọc tương thích/ghi chuyển tiếp→backfill→verify→contract/drop. Chỉ drop sau khi không còn code/worker/job/replay cần cột cũ. Với local một version, có thể dùng maintenance window dừng toàn bộ process của service và migration atomic đã test, nếu không ảnh hưởng contract và không mất dữ liệu                                                         |
| UNIQUE/FK/CHECK/EXCLUDE không tạo được do dữ liệu cũ           | Query đếm và liệt kê conflict có scope, thống nhất cách sửa theo nghiệp vụ rồi backfill. Không tự xóa row, gộp khách theo phone, cắt tiền hoặc bỏ constraint để chạy tiếp. Occupancy phải kiểm xung đột cả staff và mọi resource, mọi branch                                                                                                                                    |
| Backfill nhiều row                                             | Batch theo PK/cursor, checkpoint, retry/idempotent, giới hạn lock/thời gian; không HTTP sang service khác khi giữ DB lock. Ghi expected row count và cách tiếp tục; không chạy seed demo thay backfill                                                                                                                                                                          |
| Tiền/audit/history/snapshot                                    | Không sửa tiền đã ghi, không xóa audit/history hoặc lấy giá/rate hiện tại để bịa snapshot cũ. Thiếu nguồn lịch sử thì giữ nullable/đánh dấu dữ liệu cần xử lý và chặn bước phụ thuộc theo rule, hoặc đưa ra quyết định nghiệp vụ được review; không tự điền0. Điều chỉnh tài chính qua bản ghi bù theo BR                                                                       |
| RLS/grant/extension                                            | Migration tạo policy/helper trong DB mình, runtime NOBYPASSRLS, test tenant/customer/branch âm tính; grant bảng mới, revoke UPDATE/DELETE cho ledger/audit/history append-only. Role/extension chung hoặc init/compose đổi do Member-1 điều phối; không tắt RLS để backfill ứng dụng                                                                                            |
| Migration chưa merge, chỉ chạy trên DB test riêng dùng bỏ được | Có thể revert/regenerate rồi test lại toàn chuỗi. Không sửa nếu người khác đã dùng branch/migration đó; khi có nghi ngờ coi như đã được dùng và thêm migration mới                                                                                                                                                                                                              |
| Migration đã merge hoặc đã apply lên DB tích hợp               | Bất biến: thêm migration sửa tiếp, không đổi tên/số/nội dung file cũ, không fake/rewrite/delete `typeorm_migrations`. Trước merge phát hiện timestamp trùng thì tác giả migration chưa merge đổi timestamp/class, rebase và test lại                                                                                                                                            |
| Migration fail giữa chừng                                      | Transactional: xác nhận rollback thật và history không ghi success. Nontransactional: có thể còn DDL/index invalid/dữ liệu dở; kiểm trạng thái trước retry, không rerun mù. Pending migration cũ đang fail sẽ chặn migration sửa mới đứng sau nó: cần repair SQL/script được review và lưu dấu vết hoặc recovery trước khi rerun nguyên migration, không sửa migration đã merge |
| Thay field trong event / có job cũ                             | Decoder/backfill phải đọc được event cũ, kiểm cả outbox/delayed job/DLQ/replay. Không sửa payload đã phát để giả là version mới. Breaking payload tạo major event mới và kế hoạch consumer/upcast theo rule có dữ liệu xác định; không xóa decoder cũ chỉ vì code mới đã deploy                                                                                                 |
| Chuyển bảng/ownership sang service khác                        | DB3 + ADR; thiết kế export/import job do owner điều phối, giữ ID/tenant/audit/idempotency, reconcile rồi mới chuyển writer/read route. Chỉ một nguồn ghi authoritative tại mỗi thời điểm; không thêm cross-DB JOIN/FK hoặc cho service đọc DB người khác làm giải pháp lâu dài                                                                                                  |

Ca chưa nằm trong bảng: ghi rõ điều chưa biết, dừng **phần thay đổi phụ thuộc đó** và nhờ owner/Member-1 phân loại; không bịa default hoặc workaround phá baseline. Các phần khác tiếp tục bằng contract/mock cũ. Không hứa quy trình tự động giải quyết mọi nghiệp vụ mới chưa được quyết định.

### 4. Cấu hình và thứ tự chạy đã chốt

- Mỗi service dùng `synchronize:false`, `migrationsRun:false`, `migrationsTableName:'typeorm_migrations'` trong DB riêng, `migrationsTransactionMode:'each'`. CLI `run/revert` phải giữ cùng mode `each`; TypeORM mặc định `all` không phù hợp nếu có migration `transaction=false`.
- DDL bình thường nằm trong transaction của migration. Với mode `each`, các migration trước đã thành công vẫn commit nếu migration sau fail; chỉ migration đang lỗi được rollback, không coi cả batch đã quay về đầu. `CREATE INDEX CONCURRENTLY` cần migration riêng `transaction=false`, kiểm index valid sau chạy; không bọc lại bằng transaction bên ngoài. `IF NOT EXISTS` không tự sửa được index invalid sau một lần build lỗi.
- Migration/backfill đặt lock timeout5s và statement timeout60s cho DDL ngắn; batch lớn hoặc index concurrent có timeout riêng được review/ghi trong PR. Timeout phải fail rõ, không bỏ timeout để chờ vô hạn. Nontransactional dùng dedicated QueryRunner/session và reset setting trong finally; không dùng session SET tenant-context trên pool business.
- App dùng runtime role; CLI migration dùng DB_MIGRATION_* riêng, thiếu thì fail rõ, không fallback sang runtime role hoặc tự lấy credential nguồn monolithic. Backfill bằng role đặc quyền vẫn phải lọc tenant_id/PK rõ và kiểm dữ liệu từng tenant, không dựa vào RLS của superuser. Không cho app tự lấy admin credential. Không tự chạy migrate+seed từ entrypoint API. Cài đặt/sửa `docker/postgres-init.sh` không phải migration cho volume đã có dữ liệu.
- Thứ tự trong service: kiểm DB đích/pending→backup nếu DB có giá trị→dừng process không tương thích/worker ghi→migrate→backfill/verify→start version tương thích→smoke. Không mặc định cần dừng toàn bộ6 service; dùng compatibility/queue để cô lập phần ảnh hưởng.

### 5. Rollback, backup và điều kiện merge

`down()` hoàn tác schema không đồng nghĩa khôi phục dữ liệu. Drop một cột mới có row được ghi sau deploy sẽ mất dữ liệu; rename/type conversion có thể không đảo được; down tạo lại bảng rỗng không phục hồi row đã xóa. PR phải chỉ rõ: **lossless down**, **down chỉ trước khi có write mới**, hoặc **forward-fix/restore**. Nếu không lossless, down phải fail rõ khi điều kiện không đạt, không lặng lẽ xóa dữ liệu. Không tự động revert trên DB dùng chung sau một lỗi API.

DB tích hợp/demo có dữ liệu cần giữ: backup riêng service trước DB2/destructive change, kiểm restore vào DB kiểm chứng tách biệt, ghi người chạy/commit/migration/row counts/tổng tiền. Backup không được commit; cách thao tác ở tài liệu local. Restore có thể mất write sau thời điểm backup: phải xác định điểm cắt, đối soát các service khác và event đã phát, không tuyên bố rollback một DB là rollback toàn hệ thống.

| Gate theo thay đổi          | Bằng chứng cần có trước merge                                                                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mọi migration               | Fresh DB apply toàn chuỗi; upgrade fixture DB cũ; `show` không còn pending ngoài dự kiến; entity/record khớp schema; seed chạy2 lần không nhân đôi fixture |
| DB2 có dữ liệu              | Backfill/NULL/duplicate/FK/check verification; không mất row/tổng tiền; recovery test đúng khả năng; migration failure không ghi success giả               |
| RLS/audit/finance/occupancy | Test runtime role non-superuser: tenant/customer/branch isolation, không sửa/xóa append-only; unique/idempotency/concurrency vẫn đạt                       |
| DB3                         | Contract/examples/types/mock/consumer và old queued event compatibility; integration theo version cũ/mới hoặc maintenance plan có kiểm chứng               |

Các gate DB phải được owner thêm vào test/CI khi migration nghiệp vụ đầu tiên xuất hiện. CI hiện tại chỉ kiểm scaffold/contract, **chưa tự chạy các gate migration này**; không đánh dấu PASS từ healthcheck. Reviewer phải thấy lệnh/kết quả thật trong PR.

### 6. Version và tránh chặn cả nhóm

DB migration timestamp/history độc lập từng service; không phải API version. DB1/DB2 giữ nguyên BR/API/event thì contract baseline vẫn1.0.1, chỉ ghi schema change history và model mới. Không buộc4 người khác đổi code vì thêm index/cột private.

Đổi hợp đồng: thêm field chỉ coi tương thích sau khi test consumer, vì schema hiện `additionalProperties:false`; đổi/xóa field, type, meaning, nullability, error/state hoặc auth có thể breaking dù path không đổi. Patch cho sửa tài liệu không đổi nghĩa; minor khi chứng minh backward-compatible; major khi breaking. Baseline bundle hiện giữ `info.version`/x-baseline đồng nhất6 OpenAPI: Member-1 cập nhật bundle version/date/changelog và docs liên quan; service không đổi API chỉ đổi nhãn bundle, không cần viết lại nghiệp vụ. Event `.v1/schemaVersion=1` chỉ chuyển major khi payload breaking, không đổi suffix vì một DB index.

Mỗi service owner chuẩn bị/test migration riêng; ≥1 reviewer là gate merge bình thường, không phải yêu cầu tất cả5 người hoặc chủ project xác nhận từng cột. Chỉ coordination phần thực sự ảnh hưởng; người khác tiếp tục code theo version đã chốt/mock. P0 scope không được mở thêm chức năng dưới tên “sửa DB”.

### 7. Tham chiếu và khác biệt với monolithic

| Nguồn chỉ đọc dưới `D:/DUT/3. PBL6/Spa-SaaS`                                              | Kế thừa / điều chỉnh đích                                                                                                           |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE.md` mục “Ba quy ước bắt buộc”, “Migration”; `README.md` mục “Ba quy ước bắt buộc” | Giữ synchronize=false, không sửa migration đã merge, review SQL, down/seed/grants và RLS; timestamp13 theo mẫu1726300000NNN         |
| `docs/01-quy-trinh-phat-trien-nhom.md` mục2/5; `.github/pull_request_template.md`         | Giữ spec cùng PR và review migration; đổi từ backend lead giữ DB chung sang owner từng service + reviewer, Member-1 review ca DB2/3 |
| `apps/api/src/infra/database/data-source.ts`                                              | Giữ tách migration credential/runtime; không copy quyền superuser sang app; target chốt mode each/migrationsRun=false và DB riêng   |
| `apps/api/src/infra/database/migrations/1726300000023-GatewayPayment.ts`                  | Ví dụ unique/check/index/composite tenant FK/grant và down; không copy FK xuyên domain sang DB tách service                         |
| `apps/api/src/infra/database/migrations/1726300000024-SubscriptionInvoices.ts`            | Ví dụ migration sau thêm constraint, grant/revoke append-only; down có DROP minh họa vì sao rollback schema chưa khôi phục dữ liệu  |

Expand/backfill/contract, compatibility event cũ, lock timeout, recovery/restore và phân loại DB1–DB3 là **quy trình đích đã chốt** để khắc phục transaction/DB chung của monolithic; không tuyên bố nguồn đã có đầy đủ các cơ chế đó.
