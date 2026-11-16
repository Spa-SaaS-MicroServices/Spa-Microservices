# Hai web và phân chia feature [đã chốt]

Nguồn UI: SOURCE_ROOT `apps/web-admin/src`, `apps/web-client/src`, `docs/ba/06-dac-ta/wireframes.md`, `docs/ui/_tokens.md`. Route đích bên dưới là [đã chốt], không phải sao chép path cũ. Không mobile; không trang “đang xây dựng” giả tính năng hoàn chỉnh.

## 1. Shell và ranh giới sửa file

Nhánh triển khai Member-1 đã có auth shell, `/login` hai cổng, `/register` và `/profile` web khách. Registry nhận module theo quy ước `05-feature-module-guide.md`; các màn catalog/workforce/booking/checkout do owner tương ứng bổ sung.

Member-1 sở hữu `src/App.tsx`, `src/main.tsx`, `src/lib/**`, `src/components/**`, router/auth provider và package config của cả hai web. Member-2..5 chỉ sửa `src/features/{catalog,workforce,booking,checkout}/**` tương ứng; Member-1 giữ `features/auth/**`. Mỗi feature export `routes` từ `routes.tsx`; shell import route modules cố định từ ngày1; không cùng sửa navigation.tsx. Feature có thể dùng component chung sẵn, muốn thêm chung mở PR riêng qua Member-1.

Runtime API base `http://localhost:3000/api`; đóng gói config runtime trong `src/lib/config.ts`, không hardcode URL service trong feature. Contract mock base `http://localhost:4010/api`. Mỗi feature dùng adapter typed theo generated OpenAPI, không gửi fetch tùy tiện trong component. Đã chốt dùng fetch qua typed adapter trong lib/http.ts; không thêm Axios. Source dùng typed client, đích giữ nguyên nguyên tắc transport có kiểu. Token giữ memory, refresh theo cơ chế explicit ở lib/session; local demo dùng sessionStorage refresh [đã chốt — chỉ dùng demo local], không log token. 401 thử refresh đúng1 lần qua shared promise rồi login; 403 không refresh loop.

## 2. Web admin :5173

| Route                     | Role     | Owner/feature      | API domain                                              | AC màn hình                                                                                              |
| ------------------------- | -------- | ------------------ | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| /login                    | Guest    | Member-1/auth      | identity auth/login portal ADMIN                        | Generic error đúng portal, throttle, không để CU vào admin                                               |
| /                         | Nhân sự  | Member-1/shell     | identity auth/me                                        | Điều hướng theo role; TO→catalog, BM/RC→calendar, ST→my-schedule; SA chỉ trang session, quản trị SaaS P1 |
| /catalog/branches         | TO/BM    | Member-2/catalog   | catalog branches                                        | Danh sách/form giờ/nghỉ/ẩn; BM chỉ sửa branch mình; không nút tạo cho BM                                 |
| /catalog/services         | TO/BM/RC | Member-2/catalog   | services/categories                                     | TO CRUD; BM/RC đọc; giá/ảnh/requirements, filter và empty/error                                          |
| /catalog/resources        | TO/BM    | Member-2/catalog   | resource-types/resources                                | Loại do TO quản lý; tài nguyên branch; maintenance, số lượng requirements                                |
| /catalog/planning         | TO/BM    | Member-2/catalog   | branches/{id}/planning-days                             | Publish ngày catalog; cảnh báo snapshot không sửa được; xem đã publish revision                          |
| /workforce/staff          | TO/BM    | Member-3/workforce | workforce staff                                         | Profile cho user seeded; chuyên môn/rate/active, không có mật khẩu trong feature                         |
| /workforce/shifts         | TO/BM    | Member-3/workforce | shifts/planning-days                                    | Ca tuần, xung đột, dispatch; publish nhân sự, chỉ sửa ngày chưa publish                                  |
| /workforce/commissions    | TO/BM    | Member-3/workforce | commissions/adjustment/reversal                         | Lọc tháng VN; không sửa dòng gốc, lý do bắt buộc                                                         |
| /my-schedule              | ST       | Member-3/workforce | workforce me/work-shifts + booking me/appointment-items | Chỉ ca/item mình; nút trạng thái gọi booking, không workforce                                            |
| /my-commissions           | ST       | Member-3/workforce | workforce me/commissions                                | Tách số thực nhận và adjustment; loading không hiện số giả                                               |
| /booking/calendar         | BM/RC    | Member-4/booking   | booking branch appointments                             | Ngày/tuần, chi nhánh theo JWT, lifecycle đúng quyền                                                      |
| /booking/new              | RC       | Member-4/booking   | booking customers/walk-in/slots/appointments            | Tìm khách/tạo vãng lai, 1..5 dịch vụ, slot đủ điều kiện; không chờ API thật nhờ mock                     |
| /booking/appointments/:id | BM/RC    | Member-4/booking   | booking lifecycle/history                               | Check-in, item, no-show, cancel cause, đổi giờ; checkout 202 dẫn /checkout?appointmentId=...             |
| /checkout                 | BM/RC    | Member-5/checkout  | payment invoices?appointmentId                          | Poll2s tối đa30s, hiển thị processing; không giả invoice khi chưa có                                     |
| /checkout/invoices/:id    | BM/RC    | Member-5/checkout  | payment invoice/payments                                | Tổng/VAT/đã trả/cần thu, CASH/CARD full amount; khóa nút chống bấm lặp + idempotency key                 |
| /checkout/transactions    | BM/RC    | Member-5/checkout  | payment transactions                                    | Branch/date filter; chỉ settlement P0                                                                    |
| /checkout/notifications   | SA/TO/BM | Member-5/checkout  | notification logs                                       | Tenant/branch scope; SENT/FAILED/SKIPPED, không hiện secret/email ngoài scope                            |

ST đổi trạng thái item ở feature workforce nhưng transport contract booking do Member-4 sở hữu; cả hai dùng cùng schema, không copy state machine vào UI khác nhau. Route chỉ là UI authorization, service vẫn check lại. TO không vào calendar/POS theo baseline A07.

## 3. Web khách :5174

| Route                                            | Role     | Owner             | API / hành vi                                                                                     |
| ------------------------------------------------ | -------- | ----------------- | ------------------------------------------------------------------------------------------------- |
| /login, /register, /profile                      | Guest/CU | Member-1/auth     | identity register/login CUSTOMER/profile                                                          |
| /, /spas/:tenantId                               | Guest/CU | Member-2/catalog  | identity public directory + catalog public branches/services; tenantId chọn từ directory          |
| /spas/:tenantId/services/:serviceId              | Guest/CU | Member-2/catalog  | service detail; chọn branch rồi chuyển booking với serviceId                                      |
| /booking/new                                     | CU       | Member-4/booking  | 4 bước: branch+services → ngày/slot → giữ chỗ/xác nhận → kết quả; guest chuyển login rồi quay lại |
| /booking/appointments, /booking/appointments/:id | CU       | Member-4/booking  | Danh sách/chi tiết của mình, đổi/hủy theo preview; <2h hướng dẫn liên hệ spa                      |
| /checkout/invoices                               | CU       | Member-5/checkout | payment me/invoices; đọc, không có nút thu tiền/VNPay P0                                          |

Không route workforce công khai. Subdomain storefront thật, Google login, ví/giftcard/review P1/P2 không có nút giả. Link invoice từ booking dùng appointmentId filter trong danh sách invoice của mình (client filter dữ liệu được server scope), không cho truy cập invoice branch endpoint của RC.

### Tra cứu và đăng ký khách theo ADR14

Quầy chỉ tìm tên trong dữ liệu branch mình; SĐT chính xác có thể trả profile toàn hệ thống chưa giao dịch tại branch. Hiện mã hồ sơ/tên/SĐT; không hiển thị email, sức khỏe hoặc lịch sử nơi khác từ lookup; không tự chọn kết quả đầu khi trùng phone. Quyền xem lịch/hoá đơn vẫn theo scope từng API. Form đăng ký không có chức năng nhận/nối lịch sử walk-in: email mới tạo hồ sơ mới; thông báo rõ lịch cũ không tự xuất hiện và không hứa đã đồng bộ lịch sử. Không tạo nút claim hoặc trường claimProfileId P0.

## 4. Hành vi chung và mock

Mọi màn có loading/empty/error/forbidden; lỗi409 giữ form và tải lại slot/trạng thái; lỗi503 giữ lựa chọn và cho thử lại. Hold countdown lấy expiresAt server, bù clock skew bằng Date response hoặc serverNow P1; server là authority. Quay lại bước trước release hold; tab đóng không dựa unload để đảm bảo nhả, TTL server xử lý. Double-click reuse cùng Idempotency-Key; sửa form sinh key mới.

Tiền `540.000 đ`, UTC→Asia/Ho_Chi_Minh, không cộng tiền ở client làm authoritative. Label/messaging tiếng Việt. Tối thiểu responsive390px/1440px, keyboard form/errors. Theo màu/token Serenity nguồn khi áp dụng UI thật; shell hiện tại chỉ trang trạng thái.

Unit UI adapter dùng contract examples; mock 401/403/409/503 để làm trạng thái lỗi. E2E tích hợp chỉ gọi gateway, không bypass service hoặc dùng số demo hardcode.
