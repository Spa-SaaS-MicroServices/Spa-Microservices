import type { EmailTemplate } from './email-plan';

/** Email bodies are built here only; HTML from events or clients is never used. */
export interface EmailContent {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface TemplateData {
  readonly customerName: string;
  readonly code: string;
  readonly startAt: Date;
}

const VN_TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit',
  minute: '2-digit',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour12: false,
});
const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();

const COPY: Record<EmailTemplate, { subject: string; line: string }> = {
  'appointment-confirmation': {
    subject: 'Xác nhận lịch hẹn',
    line: 'Lịch hẹn của bạn đã được xác nhận',
  },
  'appointment-cancelled': { subject: 'Đã hủy lịch hẹn', line: 'Lịch hẹn của bạn đã được hủy' },
  'appointment-reminder-24h': {
    subject: 'Nhắc lịch hẹn ngày mai',
    line: 'Nhắc bạn lịch hẹn sắp tới',
  },
  'appointment-reminder-1h': {
    subject: 'Nhắc lịch hẹn sau 1 giờ',
    line: 'Lịch hẹn của bạn sẽ bắt đầu sau khoảng 1 giờ',
  },
};

export function renderEmail(template: EmailTemplate, data: TemplateData): EmailContent {
  const copy = COPY[template];
  if (!copy) throw new Error(`Mẫu email không hỗ trợ: ${String(template)}`);
  const when = VN_TIME.format(data.startAt);
  const code = oneLine(data.code);
  const name = oneLine(data.customerName);
  const text = `Xin chào ${name},\n${copy.line}: mã ${code}, lúc ${when}.\nSpaSaaS`;
  const html =
    `<p>Xin chào ${escapeHtml(name)},</p>` +
    `<p>${escapeHtml(copy.line)}: mã <strong>${escapeHtml(code)}</strong>, lúc ${escapeHtml(when)}.</p>` +
    '<p>SpaSaaS</p>';
  return { subject: `${copy.subject} ${code}`, text, html };
}
