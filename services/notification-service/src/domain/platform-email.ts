import type { EmailContent } from './templates';

export interface PlatformEmailData {
  readonly kind: string;
  readonly subject: string;
  readonly message: string;
}

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

export function platformLoginUrl(base: string): string {
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('ADMIN_PORTAL_URL phải là địa chỉ HTTP(S), không chứa thông tin đăng nhập');
  return new URL('/login', url).href;
}

const COPY: Record<string, { title: string; intro: string; steps: readonly string[] }> = {
  'tenant-approve': {
    title: 'Hồ sơ spa đã được duyệt',
    intro:
      'Hồ sơ pháp lý của spa đã được xét duyệt thành công. Bạn có thể đăng nhập để xem trạng thái spa và quản lý thông tin của mình.',
    steps: [
      'Đăng nhập cổng quản trị bằng email đã đăng ký.',
      'Kiểm tra thông tin spa và thiết lập chi nhánh.',
      'Thêm dịch vụ, nhân sự và công bố lịch trước khi nhận đặt hẹn.',
    ],
  },
  'tenant-reject': {
    title: 'Hồ sơ spa cần được bổ sung',
    intro:
      'Hồ sơ pháp lý của spa chưa được duyệt. Vui lòng xem thông tin bên dưới và cập nhật hồ sơ để được xét duyệt lại.',
    steps: ['Đăng nhập cổng quản trị.', 'Kiểm tra lý do và nộp lại thông tin, giấy phép phù hợp.'],
  },
  'tenant-suspend': {
    title: 'Hoạt động spa đang tạm đình chỉ',
    intro:
      'Spa hiện bị tạm đình chỉ hoạt động. Vui lòng xem thông tin bên dưới và đăng nhập để kiểm tra chi tiết.',
    steps: [
      'Kiểm tra thông tin hồ sơ và lý do đình chỉ.',
      'Liên hệ quản trị nền tảng nếu cần hỗ trợ.',
    ],
  },
  'tenant-resume': {
    title: 'Đã gỡ đình chỉ spa',
    intro:
      'Quản trị nền tảng đã gỡ đình chỉ cho spa. Vui lòng đăng nhập để kiểm tra kỳ sử dụng và trạng thái hoạt động hiện tại.',
    steps: ['Đăng nhập cổng quản trị và kiểm tra thông tin spa.'],
  },
  'tenant-renewed': {
    title: 'Kỳ sử dụng đã được gia hạn',
    intro:
      'Kỳ sử dụng của spa đã được cập nhật. Đây là thông báo gia hạn, không phải xác nhận thanh toán.',
    steps: ['Đăng nhập cổng quản trị để kiểm tra gói và thời hạn sử dụng.'],
  },
};

/** Presentation only: existing event payloads and queued messages remain readable. */
export function renderPlatformEmail(data: PlatformEmailData, loginUrl: string): EmailContent {
  const copy = (Object.hasOwn(COPY, data.kind) ? COPY[data.kind] : undefined) ?? {
    title: 'Thông tin spa vừa được cập nhật',
    intro: 'SpaSaaS có thông báo mới dành cho bạn. Vui lòng xem chi tiết bên dưới.',
    steps: ['Đăng nhập cổng quản trị để xem thông tin.'],
  };
  // Approval reasons are operational notes (e.g. "oke"), not onboarding copy.
  // Keep all other messages, especially rejection reasons and renewal dates.
  const statuses: Record<string, string> = {
    ACTIVE: 'Đang hoạt động',
    PENDING: 'Chờ duyệt',
    REJECTED: 'Chưa được duyệt',
    SUSPENDED: 'Tạm đình chỉ',
  };
  const details =
    data.kind === 'tenant-approve'
      ? ''
      : data.message.replace(
          /Trạng thái hiện tại: (ACTIVE|PENDING|REJECTED|SUSPENDED)\./g,
          (_, status: string) => `Trạng thái hiện tại: ${statuses[status]}.`,
        );
  const footer =
    'Bạn nhận email này vì là chủ spa đã đăng ký trên SpaSaaS. Đây là email tự động, vui lòng không trả lời trực tiếp.';
  const text = [
    'SpaSaaS',
    copy.title,
    'Xin chào chủ spa,',
    copy.intro,
    ...(details ? ['Chi tiết thông báo', details] : []),
    'Bước tiếp theo',
    ...copy.steps.map((step, i) => `${i + 1}. ${step}`),
    `Đăng nhập quản trị: ${loginUrl}`,
    footer,
  ].join('\n\n');
  const html = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(copy.title)}</title></head>
<body style="margin:0;padding:0;background:#f3f7f6;color:#193c36;font-family:Arial,Helvetica,sans-serif;line-height:1.65;word-break:break-word">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(copy.intro)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f7f6"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid #dce8e4;border-radius:16px;overflow:hidden">
<tr><td style="padding:24px;background:#005f55;color:#ffffff"><span style="font-size:25px;font-weight:700;letter-spacing:0.5px">SpaSaaS</span><br><span style="font-size:13px;color:#d2eee6">Đồng hành cùng hoạt động spa của bạn</span></td></tr>
<tr><td style="padding:28px 24px"><h1 style="margin:0 0 20px;font-size:25px;line-height:1.35;color:#004c44">${escapeHtml(copy.title)}</h1>
<p style="margin:0 0 12px">Xin chào chủ spa,</p><p style="margin:0 0 24px">${escapeHtml(copy.intro)}</p>
${details ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:16px;background:#f0f6f3;border-left:3px solid #005f55;border-radius:4px"><strong>Chi tiết thông báo</strong><p style="margin:8px 0 0;white-space:pre-line">${escapeHtml(details)}</p></td></tr></table>` : ''}
<h2 style="margin:24px 0 12px;font-size:18px">Bước tiếp theo</h2><ol style="margin:0 0 24px;padding-left:22px">${copy.steps.map((step) => `<li style="margin-bottom:8px">${escapeHtml(step)}</li>`).join('')}</ol>
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#005f55" style="border-radius:8px;mso-padding-alt:14px 24px"><a href="${escapeHtml(loginUrl)}" style="display:inline-block;padding:14px 24px;color:#ffffff;font-size:16px;font-weight:700;text-decoration:none">Đăng nhập quản trị</a></td></tr></table>
<p style="margin:20px 0 0;font-size:12px;color:#546c65">Nếu nút không mở được, hãy sao chép liên kết sau vào trình duyệt:<br><a href="${escapeHtml(loginUrl)}" style="color:#005f55;word-break:break-all">${escapeHtml(loginUrl)}</a></p></td></tr>
<tr><td style="padding:20px 24px;border-top:1px solid #e4ede9;font-size:12px;color:#61776f">${escapeHtml(footer)}</td></tr>
</table></td></tr></table></body></html>`;
  return { subject: data.subject, text, html };
}
