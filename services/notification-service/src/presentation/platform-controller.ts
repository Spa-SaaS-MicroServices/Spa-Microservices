import { Controller, Get, Req, Query } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PlatformNotices } from '../infrastructure/platform-notices';
import { fail } from '../domain/errors';
@Controller()
export class PlatformController {
  constructor(private readonly notices: PlatformNotices) {}
  @Get('platform-notices') async logs(
    @Req() r: { headers: Record<string, string | undefined>; requestId?: string },
    @Query() q: Record<string, string>,
  ) {
    if (
      Object.keys(q).some((k) => !['page', 'pageSize'].includes(k)) ||
      Object.values(q).some((v) => typeof v !== 'string' || !/^\d+$/.test(v))
    )
      fail(400, 'VALIDATION_ERROR', 'Phân trang không hợp lệ');
    const page = Number(q.page ?? 1),
      pageSize = Number(q.pageSize ?? 20);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      (page - 1) * pageSize > 2147483647
    )
      fail(400, 'VALIDATION_ERROR', 'Phân trang không hợp lệ');
    return this.notices.logs(
      await this.notices.authenticate(r.headers.authorization, r.requestId ?? randomUUID()),
      page,
      pageSize,
    );
  }
}
