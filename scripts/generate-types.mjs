import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import openapiTS, { astToString, COMMENT_HEADER } from 'openapi-typescript';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
mkdirSync('packages/contracts/generated', { recursive: true });
for (const name of ['identity', 'catalog', 'workforce', 'booking', 'payment', 'notification']) {
  const ast = await openapiTS(
    new URL(`../docs/contracts/${name}-service.openapi.yaml`, import.meta.url),
  );
  writeFileSync(`packages/contracts/generated/${name}.d.ts`, COMMENT_HEADER + astToString(ast));
}
console.log('Generated six transport type declarations from OpenAPI.');
