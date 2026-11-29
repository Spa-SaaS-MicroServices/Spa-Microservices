# Event contract 1.0.1 — đã đóng băng

CR-001 bổ sung `platform.notice-requested.v1` từ Identity tới Notification qua queue riêng `spa.notification.platform.v1`. Schema: [platform-notice.schema.json](platform-notice.schema.json). `eventId` là ID outbox ổn định; `aggregateId` phải bằng `tenantId`. Payload chỉ gồm email nhận, loại thông báo, tiêu đề và nội dung thuần văn bản; không chứa giấy phép, mật khẩu hoặc SMTP credential. Notification lưu inbox/delivery theo eventId, replay không tạo thư mới. SMTP kết quả UNKNOWN hoặc lease hết hạn không tự gửi lại. Quy tắc P0 bên dưới giữ nguyên.

Baseline 1.0.1 có hiệu lực từ 2026-11-15. Tên event giữ hậu tố `.v1` và `schemaVersion=1`; đây là phiên bản major của payload, không đổi thành hậu tố `.v1.0.0`. Không có lựa chọn producer/consumer/payload chờ duyệt trong P0. Bản bundle 1.0.1 chỉ làm rõ nghiệp vụ identity/booking và scope suspended theo ADR14; tên event, schemaVersion, JSON Schema và payload giữ nguyên.

Nguồn hành vi: baseline BR10–BR18, DECISIONS F19/F21/F22 và notification code monolithic. Tên event, schema envelope, transport/outbox/inbox là thiết kế mới.

## 1. Danh mục

| Event                         | Producer / thời điểm atomic với outbox | Consumer / effect                                                                       | aggregateId       |
| ----------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------- | ----------------- |
| appointment.created.v1        | booking / xác nhận NONE hoặc đặt hộ    | notification: confirmation + reminder24h/1h                                             | appointmentId     |
| appointment.rescheduled.v1    | booking / đổi lịch thành công          | notification: supersede request cũ, reminder phiên bản mới; không email xác nhận mới P0 | appointmentId     |
| appointment.cancelled.v1      | booking / hủy hoặc no-show             | notification: cancel reminder; email hủy chỉ CANCELLED, NO_SHOW chỉ SKIPPED reminders   | appointmentId     |
| appointment.item-completed.v1 | booking / item lần đầu DONE            | workforce: commission theo item/rates snapshot                                          | appointmentItemId |
| appointment.completed.v1      | booking / check-out COMPLETED          | payment: invoice; notification: hủy reminder còn lại, không gửi email khác              | appointmentId     |

Mọi event có `eventId` UUID, `type` đúng bảng, `schemaVersion=1`, `aggregateId`, `aggregateVersion` int tăng đơn điệu theo aggregate, `occurredAt` UTC, `tenantId`, `requestId`, `payload`. Item aggregate version riêng, DONE chỉ phát1 lần. Appointment version tăng cho mỗi mutation; consumer không cần thấy mọi version, full snapshot cho phép áp version mới nhất. Payload tenant phải bằng envelope, appointmentId/itemId khớp aggregate.

## 2. Transport/reliability

- Queue đích: `spa.notification.events.v1`, `spa.workforce.events.v1`, `spa.payment.events.v1`. Dispatcher booking fan-out **mỗi đích một job**, không đưa nhiều subscriber vào cùng queue rồi mong broadcast.
- `jobId=<consumer>-<eventId>` (BullMQ jobId không dùng dấu `:`), job name=type. Payload=nguyên envelope. Giữ completed jobs7 ngày; không coi job retention là dedupe nghiệp vụ.
- Outbox row ghi trong cùng transaction business. Dispatcher poll1s, lease30s bằng FOR UPDATE SKIP LOCKED; theo dõi delivered_destinations từng đích. Chỉ complete outbox khi tất cả đích enqueue ACK. Crash sau add trước ACK sẽ enqueue lại; inbox chặn trùng.
- Redis mất: outbox còn PostgreSQL. Khi recovery có thể enqueue lại outbox trong7 ngày; inbox durable chặn effect trùng. Notification email_request scheduler chạy quét due để phục hồi delayed reminder mất Redis.
- Consumer validate schema/type/version/tenant trước DB; insert inbox + side effect cùng TX. Failure rollback inbox. Unsupported version/schema vào quarantine và cảnh báo, không retry vô hạn.
- Retry tối đa5 attempts, exponential backoff1s/2s/4s/8s, jitter; sau đó giữ failed job + ghi dead_letter trong DB consumer (`event_id,type,payload,error_code,failed_at,attempts`, không chứa secret). Owner replay bằng CLI có audit; giữ eventId cũ.
- Không có ordering toàn cục. Notification lấy aggregateVersion cao nhất; version cũ không enqueue mail mới. Payment full completed snapshot không cần created event. Workforce unique item DONE, không phụ thuộc paid.
- Test consumer payload hợp lệ riêng; inject queue/outbox fake để unit test. Không tự gọi endpoint web public để giả event từ worker.
- SLO local: khi dependency khỏe, outbox→effect≤5s, invoice UI polling timeout30s; vượt timeout hiện “đang xử lý” và cho kiểm tra lại, không nhấn checkout lần nữa bằng key mới.
- SMTP không exactly-once: xem giới hạn trong architecture; không gọi EMAIL SENT khi chỉ enqueue thành công.

## 3. Schema và ví dụ máy đọc được

Các JSON Schema bên dưới là định nghĩa envelope/payload chuẩn. `definitions` dùng JSON Schema Draft7. Payload event là contract nội bộ độc lập, có snapshot rate để tính hoa hồng; DTO HTTP công khai không chứa các rate nội bộ này. Validation business bổ sung: completed appointment phải status COMPLETED và ≥1 item DONE; item-completed item.status=DONE; appointment cancelled status CANCELLED/NO_SHOW. P0 depositAmount=0. Customer email nullable vì walk-in có thể không email.

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "eventId",
    "type",
    "schemaVersion",
    "aggregateId",
    "aggregateVersion",
    "occurredAt",
    "tenantId",
    "requestId",
    "payload"
  ],
  "properties": {
    "eventId": {
      "type": "string",
      "format": "uuid"
    },
    "type": {
      "enum": [
        "appointment.created.v1",
        "appointment.rescheduled.v1",
        "appointment.cancelled.v1",
        "appointment.item-completed.v1",
        "appointment.completed.v1"
      ]
    },
    "schemaVersion": {
      "const": 1
    },
    "aggregateId": {
      "type": "string",
      "format": "uuid"
    },
    "aggregateVersion": {
      "type": "integer",
      "minimum": 1
    },
    "occurredAt": {
      "type": "string",
      "format": "date-time"
    },
    "tenantId": {
      "type": "string",
      "format": "uuid"
    },
    "requestId": {
      "type": "string",
      "format": "uuid"
    },
    "payload": {
      "type": "object"
    }
  },
  "$schema": "http://json-schema.org/draft-07/schema#",
  "definitions": {
    "AppointmentItem": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "serviceId",
        "serviceName",
        "staffId",
        "staffName",
        "resourceIds",
        "unitPrice",
        "startAt",
        "endAt",
        "status",
        "serviceCommissionRate",
        "staffCommissionRate"
      ],
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid"
        },
        "serviceId": {
          "type": "string",
          "format": "uuid"
        },
        "serviceName": {
          "type": "string"
        },
        "staffId": {
          "type": "string",
          "format": "uuid"
        },
        "staffName": {
          "type": "string"
        },
        "resourceIds": {
          "type": "array",
          "items": {
            "type": "string",
            "format": "uuid"
          }
        },
        "unitPrice": {
          "type": "integer",
          "minimum": 0,
          "maximum": 999999999,
          "description": "Số nguyên VNĐ"
        },
        "startAt": {
          "type": "string",
          "format": "date-time"
        },
        "endAt": {
          "type": "string",
          "format": "date-time"
        },
        "status": {
          "type": "string",
          "enum": ["PENDING", "IN_PROGRESS", "DONE", "CANCELLED"]
        },
        "serviceCommissionRate": {
          "anyOf": [
            {
              "type": "number",
              "minimum": 0,
              "maximum": 1,
              "multipleOf": 0.0001
            },
            {
              "type": "null"
            }
          ]
        },
        "staffCommissionRate": {
          "anyOf": [
            {
              "type": "number",
              "minimum": 0,
              "maximum": 1,
              "multipleOf": 0.0001
            },
            {
              "type": "null"
            }
          ]
        }
      }
    },
    "Appointment": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "code",
        "tenantId",
        "branchId",
        "customerId",
        "customerName",
        "customerEmail",
        "startAt",
        "endAt",
        "status",
        "items",
        "depositMode",
        "depositAmount",
        "taxRate",
        "note",
        "version"
      ],
      "properties": {
        "id": {
          "type": "string",
          "format": "uuid"
        },
        "code": {
          "type": "string"
        },
        "tenantId": {
          "type": "string",
          "format": "uuid"
        },
        "branchId": {
          "type": "string",
          "format": "uuid"
        },
        "customerId": {
          "type": "string",
          "format": "uuid"
        },
        "customerName": {
          "type": "string"
        },
        "customerEmail": {
          "anyOf": [
            {
              "type": "string",
              "format": "email"
            },
            {
              "type": "null"
            }
          ]
        },
        "startAt": {
          "type": "string",
          "format": "date-time"
        },
        "endAt": {
          "type": "string",
          "format": "date-time"
        },
        "status": {
          "type": "string",
          "enum": ["CONFIRMED", "IN_PROGRESS", "COMPLETED", "CANCELLED", "NO_SHOW"]
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/definitions/AppointmentItem"
          },
          "minItems": 1
        },
        "depositMode": {
          "type": "string",
          "enum": ["NONE"]
        },
        "depositAmount": {
          "type": "integer",
          "enum": [0]
        },
        "taxRate": {
          "type": "number",
          "minimum": 0,
          "maximum": 1,
          "multipleOf": 0.0001
        },
        "note": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        },
        "version": {
          "type": "integer",
          "minimum": 1
        }
      }
    }
  },
  "allOf": [
    {
      "if": {
        "properties": {
          "type": {
            "const": "appointment.created.v1"
          }
        }
      },
      "then": {
        "properties": {
          "payload": {
            "type": "object",
            "additionalProperties": false,
            "required": ["appointment"],
            "properties": {
              "appointment": {
                "$ref": "#/definitions/Appointment"
              }
            }
          }
        }
      }
    },
    {
      "if": {
        "properties": {
          "type": {
            "const": "appointment.rescheduled.v1"
          }
        }
      },
      "then": {
        "properties": {
          "payload": {
            "type": "object",
            "additionalProperties": false,
            "required": ["appointment"],
            "properties": {
              "appointment": {
                "$ref": "#/definitions/Appointment"
              }
            }
          }
        }
      }
    },
    {
      "if": {
        "properties": {
          "type": {
            "const": "appointment.cancelled.v1"
          }
        }
      },
      "then": {
        "properties": {
          "payload": {
            "type": "object",
            "additionalProperties": false,
            "required": ["appointment", "cause", "reason"],
            "properties": {
              "appointment": {
                "$ref": "#/definitions/Appointment"
              },
              "cause": {
                "enum": ["CUSTOMER", "BRANCH"]
              },
              "reason": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        }
      }
    },
    {
      "if": {
        "properties": {
          "type": {
            "const": "appointment.item-completed.v1"
          }
        }
      },
      "then": {
        "properties": {
          "payload": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "appointmentId",
              "branchId",
              "customerId",
              "item",
              "completedAt",
              "actorId"
            ],
            "properties": {
              "appointmentId": {
                "type": "string",
                "format": "uuid"
              },
              "branchId": {
                "type": "string",
                "format": "uuid"
              },
              "customerId": {
                "type": "string",
                "format": "uuid"
              },
              "item": {
                "$ref": "#/definitions/AppointmentItem"
              },
              "completedAt": {
                "type": "string",
                "format": "date-time"
              },
              "actorId": {
                "type": "string",
                "format": "uuid"
              }
            }
          }
        }
      }
    },
    {
      "if": {
        "properties": {
          "type": {
            "const": "appointment.completed.v1"
          }
        }
      },
      "then": {
        "properties": {
          "payload": {
            "type": "object",
            "additionalProperties": false,
            "required": ["appointment", "completedAt", "actorId"],
            "properties": {
              "appointment": {
                "$ref": "#/definitions/Appointment"
              },
              "completedAt": {
                "type": "string",
                "format": "date-time"
              },
              "actorId": {
                "type": "string",
                "format": "uuid"
              }
            }
          }
        }
      }
    }
  ]
}
```

### Ví dụ check-out

```json
{
  "eventId": "70000000-0000-4000-8000-000000000001",
  "type": "appointment.completed.v1",
  "schemaVersion": 1,
  "aggregateId": "10000000-0000-4000-8000-000000000001",
  "aggregateVersion": 4,
  "occurredAt": "2026-11-16T03:00:00Z",
  "tenantId": "10000000-0000-4000-8000-000000000001",
  "requestId": "80000000-0000-4000-8000-000000000001",
  "payload": {
    "appointment": {
      "id": "10000000-0000-4000-8000-000000000001",
      "code": "APT-20261116-0001",
      "tenantId": "10000000-0000-4000-8000-000000000001",
      "branchId": "10000000-0000-4000-8000-000000000001",
      "customerId": "10000000-0000-4000-8000-000000000001",
      "customerName": "example-value",
      "customerEmail": "khach@example.com",
      "startAt": "2026-11-16T02:00:00Z",
      "endAt": "2026-11-16T03:00:00Z",
      "status": "COMPLETED",
      "items": [
        {
          "id": "10000000-0000-4000-8000-000000000001",
          "serviceId": "10000000-0000-4000-8000-000000000001",
          "serviceName": "Massage thư giãn",
          "staffId": "10000000-0000-4000-8000-000000000001",
          "staffName": "example-value",
          "resourceIds": [],
          "unitPrice": 500000,
          "startAt": "2026-11-16T02:00:00Z",
          "endAt": "2026-11-16T03:00:00Z",
          "status": "DONE",
          "serviceCommissionRate": 0.05,
          "staffCommissionRate": 0.1
        }
      ],
      "depositMode": "NONE",
      "depositAmount": 0,
      "taxRate": 0.08,
      "note": "example-value",
      "version": 1
    },
    "completedAt": "2026-11-16T03:00:00Z",
    "actorId": "20000000-0000-4000-8000-000000000001"
  }
}
```

Kết quả: invoice subtotal500000, tax40000, total/amountDue540000; commission item50000, chỉ một lần dù replay event. Các ví dụ khác do mock sinh từ schema; test phải dùng ID riêng cho tenant/branch/staff/item, không coi UUID minh họa trùng nhau là fixture nghiệp vụ.
