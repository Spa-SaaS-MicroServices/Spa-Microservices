# Contract baseline 1.0.1 — đã đóng băng

**Contract là thiết kế đích P0, không phải mô tả API nghiệp vụ đang chạy.** OpenAPI 3.0.3, một file/service; hiện runtime chỉ health. `/api/{domain}` ở gateway được bỏ prefix trước khi forward. Các service nhận path không có `/api/{domain}`.

## Quy ước bắt buộc

| Mục          | Quy tắc                                                                                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kiểu         | JSON UTF-8; UUID v4; field camelCase; DB snake_case. Tiền nguyên VNĐ, rate 0..1. Không float cộng tiền; SQL numeric(12,2) + thư viện decimal hoặc integer-safe conversion                                                                               |
| Thời gian    | UTC ISO8601 có Z; date YYYY-MM-DD theo Asia/Ho_Chi_Minh; khoảng [start,end). Không dùng timezone máy để tính ca/ngày                                                                                                                                    |
| List         | `{items,page,pageSize,total}`, page>=1, pageSize1..100; stable order createdAt,id; filter không có ghi trong spec không được tự thêm                                                                                                                    |
| Lỗi          | `{code,message,requestId,details?}`; message tiếng Việt; 400 validation, 401 token, 403 scope, 404 hidden ownership, 409 conflict, 429 throttle, 503 dependency. Không trả SQL/stack                                                                    |
| HTTP timeout | Service call 3s, gateway 5s; không retry mutation không idempotent. GET read retry 1 lần với jitter; dependency unavailable →503; không giả empty slots                                                                                                 |
| Idempotency  | Mutation protected đều có Idempotency-Key 8..128; unique(actorId,operation,key), request SHA256; khác body409; PENDING concurrent409 REQUEST_IN_PROGRESS, DONE trả nguyên status/body, retention24h; same DB transaction với write                      |
| Auth         | Bearer JWT xác minh tại service; local HS256 secret chung chỉ demo. Không tin X-User/Role/Tenant từ client; gateway bỏ header giả. Authenticated internal call có JWT gốc + X-Internal-Token; worker có scoped service context lấy từ event đã xác minh |
| Tenant       | Actor tenant từ JWT/context identity; không lấy tenantId body/query để cấp quyền. Guest tenant/subdomain phải resolve public directory, chỉ tenant đang public; booking mutation recheck operational. CUSTOMER customerId server lấy từ identity        |
| Internal     | `/internal/**` chỉ Docker network, không publish port, gateway trả404. Shared token chỉ auth service, endpoint vẫn phải authorize actor/target; event không chứa password/refresh token                                                                 |
| Concurrent   | ETag/version P1; P0 row locks + unique + exclude. Write check state dưới lock, không read-check-write ngoài transaction                                                                                                                                 |
| Response     | No 204 body. 201 tạo mới; checkout 202 invoice processing. Schema additionalProperties=false, reject unknown input; PUT đầy đủ, không ngầm PATCH                                                                                                        |
| Correlation  | Gateway sinh requestId, forward x-request-id; log service/operation/tenant/actor, không log token/email payload đầy đủ                                                                                                                                  |

Các mã lỗi thêm ngoài response chung: `PLANNING_DAY_NOT_PUBLISHED`, `PLANNING_DAY_PUBLISHED`, `SLOT_TAKEN`, `SLOT_HOLD_EXPIRED`, `HOLD_NOT_OWNED`, `SHIFT_OVERLAP`, `ITEMS_NOT_DONE`, `APPOINTMENT_INVALID_TRANSITION`, `CANCELLATION_WINDOW_CLOSED`, `INVOICE_ALREADY_PAID`, `COMMISSION_ADJUSTMENT_EXCEEDS`, `COMMISSION_ADJUSTMENT_ALREADY_REVERSED`, `IDEMPOTENCY_CONFLICT`, `REQUEST_IN_PROGRESS`, `TENANT_SUSPENDED`. Mỗi mã phải có test status đúng spec; không dùng generic500 cho business conflict.

## Mock và thay đổi

`pnpm mock` phục vụ examples OpenAPI trên localhost:4010, đường dẫn gateway đầy đủ `/api/booking/...`. Mock phản hồi theo schema/example, **không lưu trạng thái/không kiểm tra RBAC/nghiệp vụ**; header `X-Mock-Status: 409` chọn lỗi để làm UI. Với test stateful, inject fake adapter theo port, dùng fixture trong tài liệu testing.

`pnpm check:contracts` validate OpenAPI bằng Swagger Parser + kiểm tra local refs/examples. `pnpm --filter @spa/contracts generate` sinh d.ts; client chỉ import type từ generated. Không shared entity/domain/use case. Kiểu hiện tại chưa phải client HTTP runtime; mỗi feature dùng typed adapter với fetch được bọc ở lib/http.ts.

**Baseline 1.0.1 đã đóng băng ngày2026-11-15.** Mỗi owner bắt đầu code/fake adapter/UI bằng contract/mock ngay; ngày1 kiểm tra hiểu đúng và chạy tool, không mở lại các lựa chọn đã chốt, không chờ API thật hoặc Member-1 duyệt lại. Thay contract phải đi qua PR có owner producer và consumer bị ảnh hưởng review; cập nhật baseline, OpenAPI/event, ví dụ, generated types, test và task trong cùng thay đổi. Bump version hợp đồng và ghi changelog tại kiến trúc; không sửa âm thầm bản đang dùng. P1/P2 không tự trở thành scope khi P0 xong.

Mock mặc định có một bản ghi cho list/snapshot để làm happy-path UI; `X-Mock-Empty: true` trả page rỗng, `X-Mock-Role: CUSTOMER` (hoặc vai trò khác trong enum) chọn session giả cho từng feature. Hold mock có expiresAt=now+10 phút để không hết hạn vì ngày ví dụ cố định. Đây chỉ là lựa chọn fixture, không xác thực, không lọc quyền và không mô phỏng persistence; test nghiệp vụ phải dùng fake port/stateful fixture hoặc service thật. Ngày2026-11-16 trong ví dụ là ngày minh họa; seed runtime dùng ngày tương đối theo hướng dẫn local.

## Nguồn đối chiếu

Quy tắc nghiệp vụ tại `../01-business-baseline.md`. Path/schema/status ở OpenAPI là [đã chốt] mới cho microservices, không khẳng định khớp path monolithic. Tên gốc đối chiếu các `apps/api/src/modules/*/presentation/*controller.ts` dưới SOURCE_ROOT. Không sinh server stub nghiệp vụ trong giai đoạn chuẩn bị.

## Làm rõ nghiệp vụ 1.0.1 — ADR14

Được chủ project chốt ngày2026-11-15: exact-phone lookup toàn hệ thống cho BM/RC chỉ id/fullName/phone (email=null), không cấp quyền xem giao dịch bên khác; register tạo profile mới, không claim walk-in theo phone (nối hồ sơ P1); guard suspended seeded là P0, billing/lifecycle API P1. Sáu OpenAPI đồng bộ bundle1.0.1; không đổi endpoint/shape hoặc event.v1. Baseline1.0.0 là mốc gốc, 1.0.1 là bản làm rõ có version; test/AC mới ở testing mục4.1, task triển khai hiện có được bổ sung.

## Trạng thái hợp đồng và thứ tự áp dụng

Version1.0.1 — FROZEN từ2026-11-15. OpenAPI khai `x-baseline-status: frozen`, version và ngày khóa giống nhau ở cả6 file. Đây là nguồn để triển khai ngay, không phải yêu cầu xác nhận lại. “Đã chốt” khác với “đã cài đặt”: runtime hiện chỉ bootstrap/health, nghiệp vụ và IT01–12 được triển khai ở tuần1.

Phạm vi/BR/RBAC: business-baseline; field/path/status/security cụ thể: OpenAPI; event envelope/payload/retry: events.md; dữ liệu/transaction: architecture; routes/UI: web-apps. Không tự chọn một phía khi có mâu thuẫn: owner tạo PR sửa đồng bộ hợp đồng trước thay đổi implementation. Nội dung monolithic chỉ là bằng chứng nguồn, không ghi đè quyết định đích đã nêu rõ khác biệt.
