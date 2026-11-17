// SMTP outcome classification against a scripted local SMTP server (no network access).
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const {
  SmtpMailSender,
  LogMailSender,
  classifySmtpError,
  mailSenderFromEnv,
} = require('../dist/infrastructure/mail-sender');

/** behaviour: 'accept' | 'reject-rcpt' | 'hang-after-data' */
async function withSmtp(behaviour, run) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.write('220 test ESMTP\r\n');
    let inData = false;
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let index;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            if (behaviour === 'close-after-data') socket.destroy();
            else if (behaviour !== 'hang-after-data') socket.write('250 queued\r\n');
          }
          continue;
        }
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') socket.write('250 test\r\n');
        else if (verb === 'MAIL') socket.write('250 ok\r\n');
        else if (verb === 'RCPT')
          socket.write(behaviour === 'reject-rcpt' ? '550 no such user\r\n' : '250 ok\r\n');
        else if (verb === 'DATA') {
          inData = true;
          socket.write('354 go\r\n');
        } else if (verb === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(server.address().port);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}
const sender = (port) =>
  new SmtpMailSender({
    host: '127.0.0.1',
    port,
    secure: false,
    fromAddress: 'no-reply@spa.test',
    fromName: 'Spa',
    connectionTimeoutMs: 500,
    socketTimeoutMs: 500,
    transport: { ignoreTLS: true },
  });
const message = {
  messageId: '<r1@spa.test>',
  to: 'khach@example.com',
  subject: 'Xác nhận',
  text: 't',
  html: '<p>t</p>',
};

test('provider accepted the message -> ACCEPTED', async () => {
  await withSmtp('accept', async (port) => {
    assert.deepEqual(await sender(port).send(message), { kind: 'ACCEPTED' });
  });
});

test('explicit SMTP rejection -> REJECTED with the reply code', async () => {
  await withSmtp('reject-rcpt', async (port) => {
    assert.deepEqual(await sender(port).send(message), { kind: 'REJECTED', errorCode: 'SMTP_550' });
  });
});

test('timeout after DATA is ambiguous -> UNKNOWN (no automatic resend)', async () => {
  await withSmtp('hang-after-data', async (port) => {
    const result = await sender(port).send(message);
    assert.equal(result.kind, 'UNKNOWN');
  });
});

test('socket closed after DATA before the reply is ambiguous -> UNKNOWN', async () => {
  await withSmtp('close-after-data', async (port) => {
    const result = await sender(port).send(message);
    assert.equal(result.kind, 'UNKNOWN', JSON.stringify(result));
  });
});

test('connection refused proves nothing was sent -> REJECTED', async () => {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const result = await sender(port).send(message);
  assert.equal(result.kind, 'REJECTED');
});

test('classifier rules', () => {
  assert.deepEqual(classifySmtpError({ responseCode: 421 }), {
    kind: 'REJECTED',
    errorCode: 'SMTP_421',
  });
  // nodemailer labels even post-DATA socket timeouts as command CONN: still ambiguous.
  assert.deepEqual(classifySmtpError({ code: 'ETIMEDOUT', command: 'CONN' }), {
    kind: 'UNKNOWN',
    errorCode: 'ETIMEDOUT',
  });
  // Socket closed after DATA surfaces as ECONNECTION: delivery is ambiguous.
  assert.deepEqual(classifySmtpError({ code: 'ECONNECTION' }), {
    kind: 'UNKNOWN',
    errorCode: 'ECONNECTION',
  });
  assert.deepEqual(classifySmtpError({ code: 'ETIMEDOUT' }), {
    kind: 'UNKNOWN',
    errorCode: 'ETIMEDOUT',
  });
  assert.deepEqual(classifySmtpError('weird'), { kind: 'UNKNOWN', errorCode: 'SMTP_UNKNOWN' });
});

test('mail mode from env: log by default, smtp requires host and sender', async () => {
  assert.ok(mailSenderFromEnv({}) instanceof LogMailSender);
  assert.deepEqual(await new LogMailSender().send(message), { kind: 'ACCEPTED', note: 'LOG_MODE' });
  assert.throws(() => mailSenderFromEnv({ MAIL_MODE: 'smtp' }), /SMTP_HOST/);
  assert.throws(() => mailSenderFromEnv({ MAIL_MODE: 'push' }), /MAIL_MODE/);
  assert.ok(
    mailSenderFromEnv({ MAIL_MODE: 'smtp', SMTP_HOST: 'h', MAIL_FROM_ADDRESS: 'a@b.c' }) instanceof
      SmtpMailSender,
  );
});
