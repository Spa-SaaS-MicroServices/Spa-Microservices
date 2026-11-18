import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
  type ValidationError,
} from 'class-validator';
import { BookingError } from '../domain/errors';

/**
 * Body request theo booking OpenAPI 1.0.1 (additionalProperties=false): ValidationPipe
 * whitelist + forbidNonWhitelisted từ chối field lạ ở mọi cấp. Quy tắc nghiệp vụ (ngày >= hôm
 * nay, lưới 15 phút, dịch vụ khác nhau...) vẫn do domain kiểm, không lặp ở đây.
 */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const PHONE = /^0\d{9,10}$/;
const MAX_NOTE = 1000;

export class VisitItemBody {
  @IsUUID('4') serviceId!: string;
  @IsOptional() @IsUUID('4') staffId?: string | null;
}

export class VisitRequestBody {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => VisitItemBody)
  items!: VisitItemBody[];
}

export class HoldInputBody extends VisitRequestBody {
  @IsUUID('4') tenantId!: string;
  @IsUUID('4') branchId!: string;
  @Matches(DATE) date!: string;
  @Matches(DATE_TIME_UTC) startAt!: string;
}

export class ConfirmHoldBody {
  @IsUUID('4') holdId!: string;
  @ValidateIf((body: ConfirmHoldBody) => body.note !== undefined)
  @IsString()
  @MaxLength(MAX_NOTE)
  note?: string;
}

export class ReservationInputBody extends VisitRequestBody {
  @IsUUID('4') customerId!: string;
  @ValidateIf((body: ReservationInputBody) => body.customerPhone !== undefined)
  @IsString()
  @Matches(PHONE)
  customerPhone?: string;
  @Matches(DATE) date!: string;
  @Matches(DATE_TIME_UTC) startAt!: string;
  @ValidateIf((body: ReservationInputBody) => body.note !== undefined)
  @IsString()
  @MaxLength(MAX_NOTE)
  note?: string;
}

const MESSAGES: Record<string, string> = {
  whitelistValidation: 'Trường không được hỗ trợ',
  isUuid: 'Phải là UUID hợp lệ',
  matches: 'Sai định dạng',
  isString: 'Phải là chuỗi ký tự',
  maxLength: 'Vượt quá độ dài cho phép',
  isArray: 'Phải là danh sách',
  arrayMinSize: 'Chọn từ 1 đến 5 dịch vụ',
  arrayMaxSize: 'Chọn từ 1 đến 5 dịch vụ',
  nestedValidation: 'Phải là đối tượng hợp lệ',
  unknownValue: 'Dữ liệu yêu cầu không hợp lệ',
};

function details(
  errors: readonly ValidationError[],
  parent = '',
): { field: string; message: string }[] {
  return errors.flatMap((error) => {
    const field = !parent
      ? error.property
      : /^\d+$/.test(error.property)
        ? `${parent}[${error.property}]`
        : `${parent}.${error.property}`;
    const constraint = error.constraints ? Object.keys(error.constraints)[0] : null;
    const own = constraint
      ? [{ field: field || 'body', message: MESSAGES[constraint] ?? 'Giá trị không hợp lệ' }]
      : [];
    return [...own, ...details(error.children ?? [], field)];
  });
}

/** exceptionFactory của ValidationPipe: lỗi theo schema Error {code,message,requestId,details}. */
export function validationError(errors: ValidationError[]): BookingError {
  return new BookingError(400, 'VALIDATION_ERROR', 'Dữ liệu yêu cầu không hợp lệ', details(errors));
}
