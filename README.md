# Spa Microservice

Bộ khung và baseline triển khai lại SpaSaaS cho nhóm 5 người. Ngôn ngữ giao diện/tài liệu: tiếng Việt.
**Sáu service đã có nghiệp vụ P0 và hai web đã có các feature tương ứng. Bộ kiểm thử xuyên service và hướng dẫn chạy stack cô lập nằm ở mục 10 của tài liệu development/testing; trạng thái nghiệm thu phải dựa trên kết quả kiểm thử, không chỉ healthcheck.**

## Bắt đầu

1. Đọc [nghiệp vụ và nguồn](docs/01-business-baseline.md), [kiến trúc](docs/02-architecture.md).
2. Đọc [contract](docs/contracts/README.md) và file OpenAPI của service mình.
3. Đọc [hai web](docs/03-web-apps.md), [local/test/tích hợp](docs/04-development-and-testing.md).
4. Làm theo [CONTRIBUTING](CONTRIBUTING.md), agent đọc [AGENTS](AGENTS.md).

Chạy local trên máy mới: cài Node >=22, pnpm 11.20.0 và mở Docker Desktop (Linux containers), rồi chạy tại thư mục repo:

```powershell
pnpm install --frozen-lockfile
pnpm local:setup
```

`local:setup` build image, tạo database local riêng, chạy migration/seed và kiểm thử API thật một lần. Những lần sau chỉ cần mở Docker Desktop rồi chạy:

```powershell
pnpm start
```

Lệnh này bật toàn bộ sáu service, gateway, hai web, PostgreSQL và Redis, không build, migrate hay seed lại. `pnpm stop` tắt toàn bộ và giữ dữ liệu; `pnpm logs` xem log. Project cố định `spa-local`; cấu hình và secret riêng từng máy nằm trong `.local-stack/` (không commit). Không xóa thư mục này vì cần cấu hình cũ để mở lại dữ liệu. Khi sửa code, cần build lại image tương ứng trước khi `pnpm start` để chạy bản mới. Nếu thiết lập lỗi, kiểm tra log trước khi phục hồi; không tự xóa volume hoặc chạy lại seed. Các stack kiểm thử cũ dùng cùng cổng phải được dừng trước khi setup/start.

Để dựng một project Docker kiểm chứng mới, tách khỏi dữ liệu local:

```powershell
pnpm install --frozen-lockfile
pnpm stack:docker
```

| Thành phần                 | URL                                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| Web admin                  | http://localhost:5173                                                                               |
| Web khách                  | http://localhost:5174                                                                               |
| Gateway health             | http://localhost:3000/health                                                                        |
| Service health qua gateway | http://localhost:3000/api/identity/health (tương tự catalog/workforce/booking/payment/notification) |

`pnpm typecheck`, `pnpm check:contracts`, `pnpm check:boundaries`, `pnpm test`, `pnpm test:integration`, `pnpm test:stack`, `pnpm build`. Cách quản lý stack và chạy kiểm thử trình duyệt tại [development/testing, mục 10](docs/04-development-and-testing.md#10-tích-hợp-và-kiểm-chứng-local).
Node >=22; pnpm 11.20.0. Dev: `pnpm dev` chạy web/gateway và compiler watch; sau build, chạy `pnpm --filter @spa/booking-service start` ở terminal riêng để thực thi backend. Xem hướng dẫn local cho chế độ mock.

## Cấu trúc và nguồn sự thật

`services/*-service` là process/database độc lập; `apps/api-gateway`, `apps/web-admin`, `apps/web-client`; `packages/contracts` chỉ chứa kiểu sinh từ OpenAPI; `docker/`, `scripts/`, `docs/`.

- Phạm vi/tiêu chí nghiệm thu: `docs/01-business-baseline.md`.
- Quy tắc nghiệp vụ nằm trong baseline; API ở OpenAPI, event ở `events.md`; không tự suy diễn khi mâu thuẫn.
- **Baseline 1.0.1 đã đóng băng ngày 2026-11-15 theo yêu cầu chủ project.** Cả5 người bắt đầu từ contract/mock hiện có; ngày1 chỉ đọc/kiểm tra và triển khai, không chờ duyệt lại. Nhãn **[đã chốt]** chỉ thiết kế đích, không phải bằng chứng chức năng đã chạy hoặc được giảng viên duyệt.
- Task cá nhân và CSV nằm ở `_planning/`, được ignore và **không commit**. Chủ project đã chốt chuyển sang GitHub ngày 2026-11-15: repo private `Spa-SaaS-MicroServices/Spa-Microservices`, mapping owner tại `.github/CODEOWNERS`; task triển khai được quản lý bằng GitHub Issues/Project.
- Nguồn chỉ đọc: `D:/DUT/3. PBL6/Spa-SaaS`. Không copy code nghiệp vụ; chỉ truy vết hành vi và viết lại.
- Identity có seed fixture local theo tài liệu testing; chỉ có tài khoản sau khi chạy migration và seed riêng. Hướng dẫn tại [identity-service](services/identity-service/README.md).

## GitHub và phân công

- [Repository private](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices) — nhánh mặc định `develop`, `main` cho mốc ổn định.
- [Project triển khai P0](https://github.com/orgs/Spa-SaaS-MicroServices/projects/1) và [Issues](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues): 40 issue triển khai: 35 packet tuần 1 và 5 task review/báo cáo tuần 2; ba điểm nghiệp vụ đã chốt tại baseline mục10 / ADR14. Ngày tương đối, chưa chốt ngày bắt đầu.
- Member-1 `@thanhbinh1801`: identity/platform/auth; Member-2 `@1Huy2409`: catalog; Member-3 `@DangHung1110`: workforce; Member-4 `@stillthethrone`: booking; Member-5 `@icetruong`: payment/notification/checkout.
- `icetruong` đang chờ nhận lời mời organization khi thiết lập. Issue/Project vẫn ghi đúng owner; sau khi nhận lời mời, cấp quyền write, gán các issue có label `member:icetruong`, bỏ label `pending:org-invitation`, cập nhật năm dòng reviewer tạm ở CODEOWNERS và chuyển task ngày 1 từ Blocked sang Ready.
- Mỗi owner chọn packet ngày 1 của mình để bắt đầu. Definition of Done và quy tắc PR ở `CONTRIBUTING.md`; không đóng issue nghiệp vụ chỉ bằng health/mock.
- Hai milestone: **Sprint 1 — Triển khai nghiệp vụ P0 (ngày 1–7)** gồm xây dựng ngày 1–5 và tích hợp/nghiệm thu ngày 6–7; **Sprint 2 — Hoàn thiện, báo cáo và demo (ngày 8–14)**. Chưa ấn định ngày bắt đầu theo lịch.
- Trong Project, mở tab **Việc · GitHub username** để thấy việc của mình; tab **Tổng quan theo sprint** nhóm theo milestone, tab **Tiến độ công việc** theo dõi trạng thái. Mỗi tiêu đề là `[Mảng công việc] Việc cần làm`; mở issue để đọc phần **Đọc nhanh**, checklist nghiệm thu và việc phụ thuộc.
- Mã `T-M1-D2` chỉ dùng truy vết trong nội dung: `T` = task, `M1` = Member-1, `D2` = ngày kế hoạch thứ 2. `W2-M1` là phần tuần 2 của Member-1. Khi trao đổi dùng tiêu đề hoặc số issue `#`; ngày là thứ tự tương đối, chưa phải deadline theo lịch.

## Nghiệp vụ đã chốt — ADR14

BM/RC được tra SĐT chính xác toàn identity chỉ mã hồ sơ/tên/SĐT (email=null), không đọc giao dịch nơi khác. Đăng ký email mới tạo profile mới, không tự nối lịch sử walk-in theo phone; workflow xác minh/nối hồ sơ P1. Guard tenant suspended seeded là P0; workflow billing/đình chỉ/mở khóa P1. Xem baseline mục10 và architecture ADR14; quyết định không phụ thuộc issue làm rõ riêng.

## Kiểm chứng

CI tại [`.github/workflows/ci.yml`](.github/workflows/ci.yml), chạy khi có PR vào `develop`/`main` hoặc push hai nhánh này. Workflow dùng Node 22, pnpm theo `packageManager`, install frozen, format, contract/boundary checks, typecheck, workspace tests, integration PostgreSQL/Redis, build và Compose config. Bộ acceptance sáu service chạy riêng bằng `pnpm test:stack`; kiểm thử trình duyệt chạy bằng `pnpm test:browser` theo hướng dẫn local.

Kết quả kiểm tra thực tế và giới hạn được cập nhật ở cuối `docs/04-development-and-testing.md`. Healthcheck liveness không chứng minh kết nối DB/Redis hay luồng nghiệp vụ đã hoạt động.
