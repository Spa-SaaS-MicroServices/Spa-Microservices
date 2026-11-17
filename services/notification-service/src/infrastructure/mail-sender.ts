import type { MailMessage, MailSendResult, MailSender } from '../application/ports';

/*
 * nodemailer ships no TypeScript declarations and @types/nodemailer is not a dependency
 * (adding one means a lockfile change owned by Member-1), so the used surface is typed here.
 */
interface Transport {
  sendMail(options: Record<string, unknown>): Promise<unknown>;
}
interface NodemailerModule {
  createTransport(options: Record<string, unknown>): Transport;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const nodemailer = require('nodemailer') as NodemailerModule;

const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;
const DEFAULT_SOCKET_TIMEOUT_MS = 20_000;
// ECONNECTION is NOT here: nodemailer also raises it when the socket closes after DATA
// while the final reply is pending, so delivery is ambiguous (UNKNOWN, no auto resend).
const NOT_DELIVERED_CODES = ['ECONNREFUSED', 'EDNS', 'EAUTH', 'ETLS'];

/** MAIL_MODE=log: nothing leaves the process; the log row is marked LOG_MODE (not a real email). */
export class LogMailSender implements MailSender {
  async send(): Promise<MailSendResult> {
    return { kind: 'ACCEPTED', note: 'LOG_MODE' };
  }
}

/**
 * Only an explicit SMTP reply code or a connection that never got established proves the
 * message was NOT delivered. Every timeout is UNKNOWN: nodemailer reports command "CONN"
 * even for a socket timeout after DATA, so the phase cannot be trusted (test proves it).
 */
export function classifySmtpError(error: unknown): MailSendResult {
  const e = (typeof error === 'object' && error !== null ? error : {}) as {
    responseCode?: unknown;
    code?: unknown;
    syscall?: unknown;
  };
  const errorCode = typeof e.code === 'string' ? e.code : 'SMTP_UNKNOWN';
  if (typeof e.responseCode === 'number' && e.responseCode >= 400)
    return { kind: 'REJECTED', errorCode: `SMTP_${e.responseCode}` };
  if (NOT_DELIVERED_CODES.includes(errorCode)) return { kind: 'REJECTED', errorCode };
  // e.g. ECONNREFUSED surfaces as ESOCKET with syscall "connect": no byte was delivered.
  if (errorCode === 'ESOCKET' && e.syscall === 'connect')
    return { kind: 'REJECTED', errorCode: 'SMTP_CONNECT_FAILED' };
  return { kind: 'UNKNOWN', errorCode };
}

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user?: string;
  readonly password?: string;
  readonly fromAddress: string;
  readonly fromName: string;
  readonly connectionTimeoutMs?: number;
  readonly socketTimeoutMs?: number;
  /** Extra nodemailer transport options (tests use { ignoreTLS: true }). */
  readonly transport?: Record<string, unknown>;
}

export class SmtpMailSender implements MailSender {
  private readonly transport: Transport;

  constructor(private readonly config: SmtpConfig) {
    const connectionTimeout = config.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS;
    this.transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: config.user ? { user: config.user, pass: config.password ?? '' } : undefined,
      connectionTimeout,
      greetingTimeout: connectionTimeout,
      socketTimeout: config.socketTimeoutMs ?? DEFAULT_SOCKET_TIMEOUT_MS,
      ...config.transport,
    });
  }

  async send(message: MailMessage): Promise<MailSendResult> {
    try {
      await this.transport.sendMail({
        from: { name: this.config.fromName, address: this.config.fromAddress },
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        messageId: message.messageId,
      });
      return { kind: 'ACCEPTED' };
    } catch (error) {
      return classifySmtpError(error);
    }
  }
}

type Environment = Record<string, string | undefined>;

export function mailSenderFromEnv(env: Environment = process.env): MailSender {
  const mode = env.MAIL_MODE ?? 'log';
  if (mode === 'log') return new LogMailSender();
  if (mode !== 'smtp') throw new Error('MAIL_MODE phải là log hoặc smtp');
  if (!env.SMTP_HOST?.trim() || !env.MAIL_FROM_ADDRESS?.trim())
    throw new Error('MAIL_MODE=smtp cần SMTP_HOST và MAIL_FROM_ADDRESS');
  const port = Number(env.SMTP_PORT ?? 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('SMTP_PORT phải là số nguyên từ 1 đến 65535');
  return new SmtpMailSender({
    host: env.SMTP_HOST,
    port,
    secure: (env.SMTP_SECURE ?? 'true') === 'true',
    user: env.SMTP_USER || undefined,
    password: env.SMTP_PASSWORD || undefined,
    fromAddress: env.MAIL_FROM_ADDRESS,
    fromName: env.MAIL_FROM_NAME || 'SpaSaaS',
  });
}
