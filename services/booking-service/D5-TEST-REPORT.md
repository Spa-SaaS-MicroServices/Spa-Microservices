# Kiểm thử issue #26 — T-M4-D5, 2026-11-24

Phạm vi: FR-BOOK-01/02/04/07/12/13, FR-RES-03/04/05, baseline 1.0.1. Thay đổi giới hạn trong booking-service. Không thêm API/event/schema/migration, không sửa dữ liệu demo hoặc service khác.

## Lỗi đã sửa

1. `now()` của PostgreSQL cố định tại lúc bắt đầu transaction. Sau khi chờ khóa, hold có thể đã hết hạn hoặc cửa sổ đổi/hủy đã đóng trong khi application vẫn thấy giờ cũ. Store lấy giờ thực tại bước kiểm tra và consume kiểm hạn trong UPDATE. Hold lưu mốc tạo tương ứng với TTL 10 phút sau khóa, giữ nguyên CHECK hiện có.
2. Hold có thể hết hạn giữa `prepareDays` và `blocking`: planner loại hold đó nhưng EXCLUDE vẫn thấy occupancy chưa nhả. Store nhả lại occupancy hết hạn trước INSERT dưới cùng các khóa ngày.
3. History/audit và `updated_at` không còn lấy mốc transaction trước khi chờ khóa; dùng thời điểm câu lệnh ghi sau khóa.

## Lệnh và kết quả

| Lệnh                                                  | Kết quả                                                                                        |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                      | PASS, dependency đã có; kiểm tra phiên bản pnpm qua registry báo lỗi mạng nhưng install exit 0 |
| `pnpm check:contracts`                                | PASS, 6 OpenAPI / 96 operations / event schema                                                 |
| `pnpm check:boundaries`                               | PASS                                                                                           |
| `pnpm typecheck`                                      | PASS, 11 tasks                                                                                 |
| `pnpm test`                                           | PASS toàn workspace; booking 44/44, web-admin 100/100, web-client 76/76                        |
| `pnpm build`                                          | PASS, 10 packages                                                                              |
| `pnpm --filter @spa/booking-service db:sql`           | Đã sinh SQL offline để rà soát; không chạy migration trên DB demo                              |
| `pnpm format:check`                                   | PASS                                                                                           |
| `pnpm --filter @spa/booking-service test:integration` | PASS 51/51 trên PostgreSQL 16 và Redis 7 dùng một lần; không skip                              |
| `git diff --check`                                    | PASS                                                                                           |

Lần chạy test ban đầu trong sandbox gặp `listen EPERM` ở các test HTTP loopback. Chạy lại với quyền mở cổng local qua `pnpm test` đã PASS. Docker Desktop ban đầu báo running nhưng engine không phản hồi ping/API; log backend ghi `no route to host`. Người dùng đã cho phép restart; sau khi dừng nhẹ các tiến trình Docker cũ và mở lại Desktop, engine đã phục hồi và bộ integration PASS. Không xóa volume hoặc sửa dữ liệu demo. Lần integration đầu sau restart phát hiện test so sánh hai chuỗi ISO có định dạng khác nhau; đã sửa test so sánh epoch milliseconds rồi chạy lại toàn bộ thành công.

## Ma trận nghiệm thu

Runner tuần tự đã chạy PASS 51/51: D1 13, D2 10, D3 11, outbox 5, D5 contention 4, D5 clock 5 và D5 migration 3. Ba suite tranh chỗ chạy tổng cộng 300 cặp race. Các vector đúng 2h/thiếu 1 ms dùng domain/application clock xác định; các ca vượt cửa sổ trong lúc chờ dùng PostgreSQL thật.

| Nhóm                    | Bằng chứng trong test                                                                                                                                                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| IT04 / FR-BOOK-01/02/07 | D1 có 100 cặp race ở store; D2 có 100 cặp ở use case; D5 thêm 100 cặp tách nút nghẽn staff xuyên branch, phòng quantity=2, giường và thiết bị, xen kẽ khách/khách và khách/quầy. Mỗi cặp đúng một thắng, một `SLOT_TAKEN`, không chồng occupancy, chỉ một lịch/history/outbox        |
| FR-RES-03/04/05         | Liệu trình cần bốn tài nguyên thuộc ba loại; EXCLUDE chặn riêng từng resource và KTV, kể cả ghi bỏ qua planner/khóa. Khoảng `[start,end)` liền kề vẫn hợp lệ                                                                                                                         |
| Hold stale / TTL        | Cleanup không chạy: GET slot loại hold hết hạn, mutation nhả mọi dòng staff/resource; hold hết hạn trong lúc chờ khóa không consume; hold mới nhận đủ 10 phút sau khóa; hết hạn trong khi planner chạy không gây conflict giả                                                        |
| Snapshot                | Confirm giữ giá/rate/tax theo hold; D5 thêm staff rate 0. Đổi lịch giữ ID/tập dịch vụ/tên/giá/service rate cũ, lấy staff/resource và staff rate của ngày mới; HTTP không lộ commission rate                                                                                          |
| IT05 / FR-BOOK-13       | D3 kiểm check-in → item IN_PROGRESS → DONE → checkout 202, DONE đồng thời chỉ một event, item chưa DONE checkout 409, trạng thái/history/outbox atomic. D5 kiểm thời điểm history/audit sau khóa                                                                                     |
| IT10 / ADR14            | D1 RLS runtime tenant/customer; D2 hold khác chủ 404; D3 tenant/branch/customer/item ownership, KTV điều động, lookup tối thiểu exact-phone, trùng phone không nối lịch, suspended vẫn đọc lịch cũ nhưng không đổi mới. Không phải nghiệm thu gateway/identity/payment toàn hệ thống |
| IT11 / FR-BOOK-04/12    | D3 đổi sang chỗ bận, ngày chưa publish và lỗi outbox giữ nguyên chỗ/lịch/history/event. Domain và vector application kiểm đúng 2h cho phép, thiếu 1 ms bị chặn. D5 dùng khóa PostgreSQL thật cho đổi/hủy vượt qua cửa sổ trong lúc chờ                                               |
| ADR13                   | Fresh migrate → empty down → migrate có sẵn ở D1. D5 chạy migration lặp trên fixture dữ liệu đã tồn tại, không pending; kiểm toàn bộ row/giá/rate/null/event ID/RLS/grants không đổi. Populated down bị từ chối và rollback cả thao tác tạm bỏ FORCE RLS                             |

## Dữ liệu, recovery và giới hạn

- Không có schema mới nên không phát sinh migration DB2/DB3, backfill hoặc kế hoạch repair. Không sửa migration D1 đã tồn tại. Kiểm tra upgrade của đợt này là triển khai code trên schema hiện có với 0 pending migration, không giả lập một schema cũ chưa từng tồn tại.
- Booking không seed master/tài khoản hoặc lịch hẹn production. Fixture mock ngày tương đối được kiểm ở unit test; dữ liệu integration chỉ tồn tại trong DB dùng một lần. Không dùng seed để thay backfill hoặc reset dữ liệu.
- `down` D1 chỉ khả dụng khi mọi bảng còn rỗng. Khi có dữ liệu, recovery là code rollback tương thích/forward-fix hoặc backup và restore đã review; các test không chứng minh phục hồi write mới hoặc side effect tại consumer khác.
- Catalog/workforce/identity dùng fake port theo contract; Integration đã chạy PostgreSQL 16 và Redis 7 thật bằng container dùng một lần. Không gửi SMTP, không khẳng định E2E cả sáu service hoặc hiệu ứng invoice/commission ở consumer.
- B11 hiện hữu: identity chưa phát `iss`/`aud`; booking chỉ kiểm giá trị khi có mặt. Kiểm bắt buộc theo architecture cần Member-1 đồng bộ producer và các consumer. Kết quả scope/RLS không thay thế tiêu chí JWT này; không tuyên bố IT10 toàn hệ thống đã hoàn tất.
- B10 của báo cáo D3 là lỗi parser rate ở payment/notification ngoài phạm vi service này; đợt D5 không chạy lại consumer thật nên không xác nhận trạng thái hiện tại của lỗi đó.

Liên kết task: [issue #26](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/26), phụ thuộc [issue #25](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/25).
