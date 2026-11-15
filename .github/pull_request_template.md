## Task / FR

Task ID: T-M?-D?; FR: ...; Closes #... (xóa nếu chưa có issue thật).

## Thay đổi và hành vi

## Kiểm chứng thực tế

Ghi lệnh, kết quả, giới hạn; không ghi test chưa chạy như đã pass.

## Database change (xóa mục này nếu không đổi DB)

- Service / FR / BR / migration timestamp13:
- Loại DB1 / DB2 / DB3; schema trước → sau và lý do:
- Dữ liệu cũ: NULL / duplicate / FK / row count / tổng tiền; nguồn và cách backfill:
- API/event/consumer ảnh hưởng? Nếu không, giải thích vì sao giữ contract version:
- Upgrade order, app/worker nào cần dừng hoặc chạy tương thích; transaction/timeout/lock:
- Recovery: lossless down / down trước write mới / forward-fix / restore; ảnh hưởng write sau backup và event đã phát:
- Bằng chứng fresh DB, upgrade DB có dữ liệu, runtime RLS/grants, seed2 lần, backfill/recovery và event cũ nếu liên quan:
- Backup/restore-test reference (chỉ metadata, không đính kèm dump/secret); designated runner/commit:

Áp dụng mục “Thay đổi database khi triển khai” trong CONTRIBUTING; migration đã merge/shared là bất biến, không reset volume hoặc sửa history để sửa lỗi.

## Checklist

- [ ] P0 AC đạt; không mở scope âm thầm
- [ ] Contract/schema/example/event khớp implementation
- [ ] Tenant/branch/customer/internal auth test
- [ ] Migration/down/RLS/grants review nếu có
- [ ] DB1/2/3 đã phân loại; schema model/seed/backfill cập nhật; khả năng phục hồi dữ liệu được ghi đúng, không chỉ có down()
- [ ] Outbox/inbox/idempotency/concurrency test nếu liên quan
- [ ] UI loading/empty/error/forbidden nếu có
- [ ] Không cross-service import/query DB; không secret/_planning staged
- [ ] CI xanh + review owner bị ảnh hưởng
- [ ] Docs cập nhật cùng PR
