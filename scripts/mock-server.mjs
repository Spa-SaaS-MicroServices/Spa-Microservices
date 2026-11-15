import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export function createMockServer() {
  const operations = [];
  for (const service of [
    'identity',
    'catalog',
    'workforce',
    'booking',
    'payment',
    'notification',
  ]) {
    const spec = parse(readFileSync(`docs/contracts/${service}-service.openapi.yaml`, 'utf8'));
    for (const [path, methods] of Object.entries(spec.paths)) {
      const pattern = new RegExp(`^/api/${service}${path.replace(/\{\w+\}/g, '[^/]+')}$`);
      for (const [method, op] of Object.entries(methods))
        operations.push({ pattern, method: method.toUpperCase(), op });
    }
  }
  return http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*'); // Local stateless mock ONLY.
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization,Content-Type,Idempotency-Key,X-Mock-Status,X-Mock-Role,X-Mock-Empty,X-Internal-Token',
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const path = new URL(req.url, 'http://mock').pathname;
    const operation = operations.find((o) => o.method === req.method && o.pattern.test(path));
    if (!operation) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          code: 'MOCK_ROUTE_NOT_FOUND',
          message: 'Không có route mock',
          requestId: 'mock',
        }),
      );
      return;
    }
    const code =
      req.headers['x-mock-status'] ?? Object.keys(operation.op.responses).find((c) => /^2/.test(c));
    const response = operation.op.responses[code];
    if (!response) {
      res.writeHead(400);
      res.end('Unsupported X-Mock-Status');
      return;
    }
    res.writeHead(Number(code), { 'Content-Type': 'application/json', 'X-Mock-Mode': 'stateless' });
    const payload = structuredClone(response.content?.['application/json']?.example ?? {});
    if (payload.expiresAt) payload.expiresAt = new Date(Date.now() + 600_000).toISOString();
    const role = req.headers['x-mock-role'];
    const roleIndex = {
      SUPER_ADMIN: 1,
      TENANT_OWNER: 2,
      BRANCH_MANAGER: 3,
      RECEPTIONIST: 4,
      STAFF: 5,
      CUSTOMER: 6,
    };
    const user = payload.user ?? (payload.role ? payload : undefined);
    if (user && roleIndex[role]) {
      Object.assign(user, {
        id: `90000000-0000-4000-8000-${String(roleIndex[role]).padStart(12, '0')}`,
        role,
        tenantId: ['CUSTOMER', 'SUPER_ADMIN'].includes(role)
          ? null
          : '10000000-0000-4000-8000-000000000001',
        branchId: ['BRANCH_MANAGER', 'RECEPTIONIST', 'STAFF'].includes(role)
          ? '20000000-0000-4000-8000-000000000001'
          : null,
        customerId: role === 'CUSTOMER' ? '30000000-0000-4000-8000-000000000001' : null,
      });
    }
    if (
      req.headers['x-mock-empty'] === 'true' &&
      Array.isArray(payload.items) &&
      'total' in payload
    ) {
      payload.items = [];
      payload.total = 0;
    }
    res.end(Number(code) === 204 ? undefined : JSON.stringify(payload));
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createMockServer();
  server.listen(Number(process.env.MOCK_PORT ?? 4010), '127.0.0.1', () =>
    console.log('Stateless contract mock ready on 127.0.0.1:4010. Not a business server.'),
  );
}
