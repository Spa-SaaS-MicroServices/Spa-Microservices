# Báo cáo W2-M3 · Nhân sự, ca làm và hoa hồng

Người phụ trách @DangHung1110 · [Issue #41](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/41)

## Phạm vi P0 và mã đã tích hợp

| Yêu cầu                  | Kết quả                                                                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| FR-STAFF-01              | TO/BM tạo, cập nhật và bật/tắt hồ sơ gắn với tài khoản Identity đã cấp sẵn. Hồ sơ có chi nhánh gốc, chuyên môn và tỷ lệ hoa hồng. Lễ tân xem được danh sách giới hạn cho nghiệp vụ đặt hộ. |
| FR-STAFF-02, FR-STAFF-08 | Quản lý xếp ca, điều động trong cùng tenant và công bố lịch theo chi nhánh/ngày. Ca chồng giữa hai chi nhánh bị chặn. Snapshot đã công bố được giữ để Booking đọc.                         |
| FR-STAFF-03, FR-STAFF-04 | KTV xem ca và item thuộc tài khoản của mình. Web admin chuyển thao tác bắt đầu/hoàn tất item sang API Booking.                                                                             |
| FR-STAFF-06              | Workforce ghi hoa hồng khi nhận event item DONE, giữ lịch sử giảm/hoàn và cho KTV xem sổ của chính mình theo kỳ Việt Nam.                                                                  |

Workforce nghiệp vụ và UI nằm trên `develop` tại [PR #61](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/pull/61) và [PR #62](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/pull/62). Smoke ngày 6 và nghiệm thu ngày 7 lên `develop` qua [PR #63](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/pull/63) và [PR #64](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/pull/64). Phạm vi nghiệp vụ theo [baseline 1.0.1](../../docs/01-business-baseline.md), [OpenAPI Workforce](../../docs/contracts/workforce-service.openapi.yaml) và [quyền các màn web](../../docs/03-web-apps.md).

## Đồng thời, phân quyền và audit

- **Ghi ca.** PostgreSQL dùng exclusion constraint theo tenant, KTV và khoảng thời gian `[start,end)`, áp dụng qua mọi chi nhánh. Ca kề đầu-cuối hợp lệ. Khi sửa, ứng dụng khóa ID ca rồi khóa ngày cũ và ngày mới theo thứ tự. Công bố cũng khóa tenant/ngày để việc ghi ca và chốt snapshot diễn ra tuần tự. Kiểm tra snapshot bao phủ cả ca điều động của KTV đã có trong snapshot của chi nhánh khác. [Migration khởi tạo](src/infrastructure/database/migrations/1795233616353-InitialWorkforce.ts), [use case xếp ca](src/application/scheduling-service.ts), [PostgreSQL store](src/infrastructure/database/scheduling-store.ts).
- **Cách ly dữ liệu.** Service đối chiếu JWT với Identity, kiểm vai trò, tenant, chi nhánh gốc và tài khoản KTV. FORCE RLS trên DB bổ sung lớp cách ly theo context của transaction. Suite kiểm runtime NOBYPASSRLS, chặn read/write chéo tenant và chặn kết nối bằng runtime role sang DB test khác. [Migration và RLS](src/infrastructure/database/migrations/1795233616353-InitialWorkforce.ts), [test migration và quyền DB](test/migration-integration.test.cjs).
- **Event và lịch sử tiền.** Booking phát `appointment.item-completed.v1` từ outbox. Workforce ghi inbox và dòng hoa hồng trong cùng transaction, chống trùng theo event ID và item ID. Ghi giảm và hoàn dùng cùng khóa dòng hoa hồng gốc để kiểm số dư trước khi thêm dòng mới. Audit giữ actor, lý do, thời điểm và request ID. [Hợp đồng event](../../docs/contracts/events.md), [ghi inbox và ledger](src/infrastructure/database/item-completion-ledger.ts), [test race và audit](test/commission-scenarios.cjs).

## Đối soát cùng Payment

| Bước                                                     | Số tiền đã kiểm qua API hoặc worker                                                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Booking item DONE, giá snapshot 500.000 ₫, tỷ lệ KTV 10% | Một dòng hoa hồng 50.000 ₫. Kỳ lấy từ `completedAt` theo giờ Việt Nam. Việc đổi tỷ lệ hồ sơ sang 20% sau công bố không đổi dòng gốc. |
| Phát lại cùng envelope bằng job ID mới                   | Một dòng hoa hồng 50.000 ₫.                                                                                                          |
| Thêm dòng giảm 10.000 ₫, sau đó hoàn điều chỉnh          | Số dư 50.000 → 40.000 → 50.000 ₫. Hoàn lần hai trả 409, dòng gốc giữ nguyên.                                                         |
| Lễ tân checkout cùng lịch hẹn                            | Một hóa đơn có subtotal 500.000 ₫, VAT 8% là 40.000 ₫, cọc 0 ₫ và phải trả 540.000 ₫.                                                |

Workforce làm tròn VNĐ theo BR14 và dùng tỷ lệ KTV trước, kể cả 0. Tỷ lệ dịch vụ chỉ dùng khi tỷ lệ KTV là null. Payment tính VAT trên subtotal theo BR16. Hai kết quả cùng truy về item DONE và giá đã chốt qua hai event tương ứng. [Cách tính hoa hồng](src/domain/commission.ts), [cách tính hóa đơn](../payment-service/src/domain/invoice.ts), [fixture và kết quả chuẩn trong hợp đồng event](../../docs/contracts/events.md).

## Bằng chứng và kịch bản demo

| Chạy kiểm chứng                                                           | Kết quả                                                                                                                                                                                      |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @spa/workforce-service test:integration`                   | 16/16 trên PostgreSQL 16 và Redis 7 dùng một lần. Bao phủ ca chồng/race publish, scope, inbox/replay, race giảm/hoàn, audit và migration fresh/upgrade/rollback.                             |
| `pnpm --filter @spa/web-admin test src/features/workforce/pages.test.tsx` | 9 ca UI cho phân quyền, hồ sơ, điều động/công bố, lịch KTV, retry cập nhật Booking và sổ hoa hồng.                                                                                           |
| `node services/workforce-service/test/booking-smoke.mjs --acceptance`     | Qua Gateway thật, BM A1 điều động sang A2, ca chồng trả 409 và ca đã chốt bị khóa. KTV hoàn tất item qua Booking, Workforce xử lý DONE/replay, Payment tạo hóa đơn và BM đối soát giảm/hoàn. |

CI Linux của commit `b8942da` trên `develop` đã pass kiểm tra contract, typecheck, test workspace, tích hợp service và build. [CI develop](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/actions/runs/44908838972).

Dùng stack dùng một lần và các token TO, BM, lễ tân, KTV theo [hướng dẫn chạy](README.md#smoke-xuyên-dịch-vụ-20). Đường chạy demo cá nhân nằm trong chế độ [nghiệm thu ngày 7](README.md#nghiệm-thu-workforce-ngày-7). Dòng JSON cuối của [script smoke](test/booking-smoke.mjs) liên kết hai ca, lịch, item, event DONE, request ID, sổ hoa hồng và hóa đơn. Dùng `completedRequestId` đối chiếu audit `commission.created`, và dùng ID dòng giảm/hoàn đối chiếu audit tương ứng.

Lượt demo W2-M3 chạy ngày 2026-11-21 với lịch hẹn ngày 2026-11-22 theo giờ Việt Nam. Bảng dưới ghi các ID từ stack test dùng một lần.

| Mốc                  | ID trong lần chạy                      |
| -------------------- | -------------------------------------- |
| Booking item         | `ada2ff78-3b32-4e60-addb-64ab393400fb` |
| Event DONE           | `193d3186-1e87-4268-9c43-68fbdc86fe92` |
| Request ID của event | `8e665f98-9408-4aa3-b2b9-cfbfe11ed212` |
| Hoa hồng gốc         | `335cf471-3920-407b-8fc6-0fc7da41a16a` |
| Hóa đơn              | `de9ffb1b-9dde-4bd8-8617-261bc0127621` |

## Review chéo

Đã review Catalog tại `b98a2da` từ phía consumer Workforce. Phần đọc metadata chi nhánh khớp với việc BM A1 điều động sang A2 trong cùng tenant. Review ghi ca đã chạy qua Gateway, phụ thuộc ADR09 và mốc chạy lại sau khi chuyển base về `develop`. [Nhận xét trên PR #58](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/pull/58#pullrequestreview-6005520854).

## Đầu việc còn mở

- Smoke trên stack dùng một lần đã chạy bằng Catalog từ PR #58 và bản thử Identity phát đúng ADR09. Nghiệm thu trên `develop` cần chuỗi Catalog #46 → #57 → #58 và JWT Identity có `iss`/`aud` từ login/refresh. Follow-up tích hợp theo [#20](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/20) và nghiệm thu theo [#21](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/21).
- Estimate tuần 2 chờ owner xác nhận và tách khỏi 42 giờ tuần 1 theo tiêu chí [#41](https://github.com/Spa-SaaS-MicroServices/Spa-Microservices/issues/41). Mốc ngày 8–14 là ngày tương đối theo [kế hoạch tuần 2](../../docs/04-development-and-testing.md#5-tuần2-review-và-báo-cáo).
