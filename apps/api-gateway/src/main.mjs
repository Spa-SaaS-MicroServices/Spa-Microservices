import http from 'node:http';
const names = ['identity', 'catalog', 'workforce', 'booking', 'payment', 'notification'];
const port = Number(process.env.PORT ?? 3000);
const origins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:5174').split(
  ',',
);
const routes = Object.fromEntries(
  names.map((name, i) => [
    name,
    process.env[`${name.toUpperCase()}_URL`] ?? `http://localhost:${3101 + i}`,
  ]),
);
const server = http.createServer(async (req, res) => {
  const requestId = crypto.randomUUID();
  const origin = req.headers.origin;
  if (origin && origins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  }
  const json = (code, data) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url, 'http://gateway');
  if (url.pathname === '/health') {
    json(200, { status: 'ok', service: 'api-gateway', mode: 'scaffold' });
    return;
  }
  const match = /^\/api\/(identity|catalog|workforce|booking|payment|notification)(\/.*)?$/.exec(
    url.pathname,
  );
  let decodedPath = '';
  try {
    decodedPath = decodeURIComponent(match?.[2] ?? '')
      .replace(/\/{2,}/g, '/')
      .toLowerCase();
  } catch {
    json(400, { code: 'VALIDATION_ERROR', message: 'Đường dẫn không hợp lệ', requestId });
    return;
  }
  if (!match || decodedPath.startsWith('/internal')) {
    json(404, { code: 'NOT_FOUND', message: 'Không tìm thấy endpoint', requestId });
    return;
  }
  try {
    const body = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 6 * 1024 * 1024) {
        json(413, { code: 'BODY_TOO_LARGE', message: 'Dữ liệu quá lớn', requestId });
        return;
      }
      body.push(chunk);
    }
    const headers = new Headers();
    for (const key of ['authorization', 'content-type', 'idempotency-key'])
      if (req.headers[key]) headers.set(key, req.headers[key]);
    headers.set('x-request-id', requestId);
    const response = await fetch(`${routes[match[1]]}${match[2] ?? '/'}${url.search}`, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(body),
      signal: AbortSignal.timeout(5000),
      redirect: 'manual',
    });
    for (const key of ['content-type', 'location', 'retry-after'])
      if (response.headers.has(key)) res.setHeader(key, response.headers.get(key));
    res.writeHead(response.status);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    json(503, {
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'Dịch vụ tạm thời không sẵn sàng',
      requestId,
    });
  }
});
server.listen(port, '0.0.0.0');
process.on('SIGTERM', () => server.close());
process.on('SIGINT', () => server.close());
