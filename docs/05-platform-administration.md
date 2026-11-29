# CR-001 — Quản trị nền tảng SpaSaaS

Chủ dự án chấp thuận ngày 2026-11-29. Đây là phần mở rộng 1.1.0 của Identity/Catalog, giữ nguyên nguồn và quy tắc P0 baseline 1.0.1. Trạng thái triển khai: đang thực hiện, chưa nghiệm thu.

## Nghiệp vụ được chốt

- Khách đăng ký spa nhập thông tin doanh nghiệp, mã số thuế, địa chỉ, người đại diện, số điện thoại, email chủ spa, subdomain và chọn gói. Giấy phép JPEG/PNG/PDF tối đa 10 MiB bắt buộc; lưu riêng tư, chỉ chủ spa tương ứng và Super Admin được đọc sau xác thực.
- Tenant mới PENDING. Super Admin xem hồ sơ và tài liệu, xác nhận đã đối chiếu, ghi lý do rồi duyệt hoặc từ chối. Duyệt lần đầu kích hoạt ACTIVE và bắt đầu kỳ hạn ngay. Không có bước thanh toán, hóa đơn thuê nền tảng hay xác nhận đã thu tiền.
- Gói có tên, mô tả, giá niêm yết, số ngày sử dụng, giới hạn chi nhánh và tài khoản nhân sự đang hoạt động. Kỳ hạn lưu bản chụp gói; sửa gói không thay đổi kỳ hạn đã cấp. Ngừng gói chỉ chặn đăng ký/gia hạn mới.
- Hết hạn chặn thao tác ghi mới và đặt lịch mới, giữ lịch sử. Gia hạn thủ công cần lý do; nếu còn hạn thì nối tiếp kỳ hiện tại. Đình chỉ do quản trị chỉ được gỡ bằng thao tác mở lại, gia hạn không tự gỡ đình chỉ.
- Thay thông tin pháp lý phải nộp lại tài liệu và duyệt lại. Tenant đang ACTIVE tiếp tục hoạt động trong lúc chờ duyệt; quản trị có thể đình chỉ riêng. Từ chối hồ sơ bổ sung không tự hủy kỳ hạn đang có.
- Chủ spa quản lý tài khoản BM/RC/STAFF trong tenant; BM chỉ quản lý RC/STAFF thuộc chi nhánh mình. Tài khoản đăng nhập thuộc Identity, hồ sơ làm việc thuộc Workforce, chi nhánh thuộc Catalog. Tạo hồ sơ thất bại sau khi tạo tài khoản phải hiện trạng thái để thử lại, không che giấu thành công một phần.
- Quản trị có tổng quan, danh sách/chi tiết tenant, duyệt hồ sơ, đình chỉ/mở lại, gói, tài khoản chủ spa, khóa/mở và thu hồi phiên, nhật ký có người thực hiện và lý do.
- Tài khoản và dữ liệu demo cũ không bị gán kỳ hạn/giá lịch sử giả. Chỉ tenant mới đăng ký theo quy trình này bắt buộc có gói.

## ADR15 — Sở hữu dữ liệu và triển khai

Identity sở hữu hồ sơ pháp lý, gói và kỳ hạn, tài khoản, nhật ký quản trị. Catalog thực thi hạn mức chi nhánh trong transaction có khóa đồng thời, lấy quyền lợi qua API Identity; Identity thực thi hạn mức tài khoản nhân sự. Không import entity hoặc truy vấn database service khác. Tài liệu riêng tư lưu qua DocumentStore, đường dẫn không trả về API; môi trường Docker cần volume riêng.

Migration Identity `1795948800000` là DB2 bổ sung, không sửa migration cũ, không backfill. Trước áp dụng cần xem SQL offline, chạy trên database dùng một lần, kiểm tra quyền runtime/RLS, rollback khi chưa có dữ liệu; sau khi có dữ liệu dùng forward-fix hoặc khôi phục đã review. Không xóa volume dùng chung.

## Điều kiện nghiệm thu

Kiểm thử unit cho chuyển trạng thái/quyền; Postgres cho migration, RLS, idempotency, giới hạn đồng thời và kỳ hạn. Kiểm thử UI từ đăng ký kèm giấy phép đến duyệt/kích hoạt, tạo tài khoản/chi nhánh, giới hạn, khóa phiên, gia hạn và lịch sử; kiểm tra lại luồng đặt lịch/thu ngân cũ. Email thật chỉ tới alias thanhbinhnkd+xxx@gmail.com đã được chỉ định. SMTP chấp nhận gửi và thư thực sự xuất hiện trong Gmail là hai bằng chứng riêng.

## Điều hướng và các ca hồi quy

Super Admin mở **Duyệt & quản lý spa** (`/platform/tenants`), chọn **Duyệt hồ sơ** trên dòng cần xử lý, xem giấy phép, xác nhận đã đối chiếu và ghi lý do. Trang **Tài khoản chủ spa** (`/platform/owners`) chỉ quản lý tài khoản đăng nhập: cấp tài khoản, khóa/mở và thu hồi phiên; không lặp liên kết duyệt hồ sơ. Hai trang phục vụ hai đối tượng khác nhau: hồ sơ spa và tài khoản người dùng. Chủ spa theo dõi trạng thái ở `/platform/workspace`, nộp lại ở `/platform/legal`.

Theo yêu cầu chủ dự án, giao diện bỏ trang Nhật ký email (`/checkout/notifications`) , Nhật ký quản trị (`/platform/audit`) và Thông báo tenant (`/platform/notices`), gồm menu và route. Dữ liệu audit, API và lịch sử riêng trong hồ sơ spa vẫn được giữ để truy vết; không thay hợp đồng backend.

Ngừng gói chỉ ngăn cấp kỳ mới. Spa có kỳ đã cấp vẫn được nộp lại và duyệt lại pháp lý với gói đó; việc duyệt lại không thay ID, giá, hạn mức hoặc ngày hết hạn của kỳ đang có. Từ chối hồ sơ bổ sung của spa đang hoạt động không hủy kỳ đã cấp. Đây là kiểm chứng quy tắc CR-001 ở trên, không mở scope hoặc thay schema/API.

Test hồi quy: `apps/web-admin/src/features/platform/platform.test.tsx` kiểm điều hướng, lọc pending, số thập phân hoa hồng, tài khoản sau trang đầu và giữ khóa chống lặp khi retry; `services/identity-service/test/platform-admin.test.cjs` và `integration.test.cjs` kiểm gói ngừng nhận mới và cập nhật gói trên PostgreSQL. `scripts/platform-review-browser.mjs` chạy các bước qua Edge với API thật, ghi ảnh/kết quả tại `test-results/browser/review/`; chỉ chạy trên stack cô lập với `MAIL_MODE=log`.

### Kết quả kiểm chứng bổ sung 2026-11-29

| Kiểm tra                                                      | Kết quả                                                        |
| ------------------------------------------------------------- | -------------------------------------------------------------- |
| Workspace unit (`pnpm test`)                                  | PASS; ca platform UI bổ sung chạy riêng đạt 7/7                |
| Identity PostgreSQL/Redis integration                         | 15/15, có hồi quy sửa/ngừng gói từng gây 503                   |
| Acceptance sáu service trên stack mới 132xx                   | 10/10                                                          |
| Browser smoke đặt lịch/hoàn tất/thu ngân/hóa đơn/quyền        | 8/8 nhóm, không pageerror                                      |
| Browser quản trị quota/nhân sự/đình chỉ/gia hạn/thu hồi phiên | 7/7 nhóm, không pageerror                                      |
| Browser duyệt/từ chối/nộp lại/tái duyệt/gói ngừng             | 6/6 nhóm, không pageerror                                      |
| Trang chủ spa → trang duyệt, layout mobile                    | PASS trên cả stack 13173 đang dùng và stack 13273 mới; chỉ đọc |
| Build, typecheck, contract/boundary và whitespace             | PASS                                                           |
| Formatter các file đợt sửa                                    | PASS; formatter toàn repo còn báo file local ngoài đợt sửa     |

Lượt acceptance chạy đồng thời với unit/build từng gặp 503 phụ thuộc ở ca publish; chạy lại độc lập đạt 10/10, không đổi timeout/assertion. Lượt khởi động khi cổng cũ bị chiếm không được coi là bằng chứng; runner nay từ chối ngay trước khi tạo container. Stack 131xx được giữ dữ liệu; backend mới được kiểm chứng ở 132xx. Email là log mode; chưa khẳng định nhận thư thật, độ khớp từng chi tiết Stitch, hoặc đầy đủ mọi tổ hợp trình duyệt/thiết bị.
