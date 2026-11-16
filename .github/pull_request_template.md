## Issue và phạm vi nghiệp vụ

- Issue triển khai: #...; dùng `Closes #...` nếu PR hoàn tất issue, nếu chỉ liên quan thì ghi `Refs #...`.
- FR / BR trong baseline: FR-... / BR...; ghi mã đầy đủ và bảo đảm Issue được liên kết cũng nêu cùng phạm vi. Với thay đổi nền tảng/CI không tác động nghiệp vụ, ghi `Không áp dụng — nền tảng`.
- Task ID: ... (chỉ dùng khi chưa có GitHub Issue; không tự tạo số issue).

Issue là nơi theo dõi phạm vi và tiêu chí nghiệm thu; PR nêu phần thực hiện trong phạm vi đó và giới hạn còn lại. Không tự đặt mã FR/BR hoặc dùng mã UC nếu baseline không định nghĩa.

Xóa các dòng không áp dụng.

## Thay đổi gì

**API / service**

- Service, endpoint/event và hành vi đã đổi.
- Nêu rõ phần nào vẫn là scaffold hoặc chưa tích hợp nếu có.

**Web Admin / Web Client**

- Luồng, trạng thái và vai trò bị ảnh hưởng; xóa mục không liên quan.

**Hạ tầng / CI**

- Cấu hình dùng chung, script, pipeline hoặc môi trường thay đổi; xóa mục không liên quan.

## Đã kiểm thử thế nào

- [ ] Unit/domain/use-case: nêu tình huống và kết quả.
- [ ] Integration DB/Redis/RLS/concurrency: nêu môi trường dùng riêng và kết quả.
- [ ] Contract/consumer: nêu schema, examples, compatibility nếu liên quan.
- [ ] UI/E2E/thủ công: nêu màn hình, vai trò, trạng thái đã kiểm tra.
- [ ] Lệnh chạy và kết quả thực tế:
- Giới hạn hoặc test chưa chạy:

Chỉ đánh dấu pass cho kiểm thử đã thực sự chạy; healthcheck không thay thế test nghiệp vụ.

## Database change (xóa mục này nếu không đổi DB)

- Service / FR / BR / migration timestamp 13 chữ số và class tương ứng:
- Phân loại DB1 / DB2 / DB3; schema trước → sau và lý do:
- Dữ liệu cũ: NULL / duplicate / FK / row count / tổng tiền; nguồn và cách backfill:
- API/event/consumer có ảnh hưởng không? Nếu không, giải thích vì sao giữ contract version:
- Thứ tự upgrade, tiến trình cần dừng/chạy tương thích, transaction/timeout/lock:
- Recovery: down lossless / chỉ trước write mới / forward-fix / restore; ảnh hưởng write sau backup và event đã phát:
- Bằng chứng fresh DB, upgrade DB có dữ liệu, RLS/grants, seed lặp, backfill/recovery/event cũ nếu liên quan:
- Backup/restore-test reference (chỉ metadata, không đính kèm dump/secret); designated runner/commit:

Áp dụng mục “Thay đổi database khi triển khai” trong CONTRIBUTING. Migration đã merge/shared là bất biến; không reset volume hoặc sửa migration history để sửa lỗi.

## Checklist Definition of Done

- [ ] P0 acceptance criteria đạt; không mở scope âm thầm
- [ ] Contract, schema, examples, generated types và event khớp implementation
- [ ] Tenant / branch / customer / internal authorization được kiểm tra nếu liên quan
- [ ] Migration, RLS, grants, seed và recovery được review nếu có đổi DB
- [ ] Outbox / inbox / idempotency / concurrency được kiểm tra nếu liên quan
- [ ] UI loading / empty / error / forbidden được xử lý nếu có UI
- [ ] Không cross-service import/query DB; không commit secret hoặc `_planning`
- [ ] CI xanh và owner bị ảnh hưởng đã review
- [ ] Tài liệu cập nhật cùng PR

## Lưu ý cho nhóm (xóa mục này nếu không có)

- Consumer/owner cần phối hợp, rollout hoặc giới hạn còn lại:
