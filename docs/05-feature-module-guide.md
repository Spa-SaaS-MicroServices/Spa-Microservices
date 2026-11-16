# Gắn UI feature vào shell

Member-1 sở hữu `src/lib/routes.ts` ở cả hai web. Registry nhận các module `src/features/{auth,catalog,workforce,booking,checkout}/routes.tsx` có sẵn lúc build. Feature owner thêm module của mình; không sửa registry/root/router hay thêm dependency. Module chưa có không được giả thành API hoặc màn nghiệp vụ hoàn tất.

Module export `routes` dạng `readonly FeatureRoute[]`; import type từ `../../lib/routes`. Mỗi route có `path`, `roles`, `public` nếu guest được xem và `render(params)`. Path tham số dùng `:tenantId`, `:id`, v.v. Route và quyền theo docs/03-web-apps.md; server vẫn xác minh quyền riêng. Shell auth đã dùng registry này. Registry chỉ nhận năm tên feature đã phân công, không cần tạo module rỗng hoặc sửa App.tsx khi thêm route.

API base dùng `src/lib/config.ts`: mặc định gateway `http://localhost:3000/api`. Khi phát triển với mock, đặt `VITE_API_BASE_URL=http://localhost:4010/api` trước khi chạy Vite; restart Vite khi đổi biến. `pnpm mock` phục vụ contract examples cho cả năm người. Mock không lưu trạng thái hay kiểm quyền; xem docs/contracts/README.md để chọn lỗi/empty/role.

Typed DTO import từ `@spa/contracts/<service>`; không copy entity/domain của backend sang UI. Shared fetch tại `src/lib/http.ts` và session tại `src/lib/session.ts`; feature dùng typed adapter bọc shared fetch, ví dụ `features/auth/api.ts`. Có thể gọi `http<ResponseType>('/catalog/...', options)`; path có domain sau gateway prefix `/api`. Mutation truyền Idempotency-Key và giữ nguyên key khi retry cùng nội dung. HTTP 401 refresh chung đúng một lần;403 không refresh.
