import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crossesService } from './boundary-rules.mjs';
let errors = 0;
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !['node_modules', 'dist'].includes(entry.name)) walk(path);
    else if (/\.(ts|tsx|mjs)$/.test(entry.name)) {
      const text = readFileSync(path, 'utf8');
      for (const match of text.matchAll(/(?:from\s*|import\s*\(|require\s*\()(['"])([^'"]+)\1/g)) {
        const spec = match[2];
        const normalized = path.replace(/\\/g, '/');
        if (
          (normalized.includes('/src/domain/') &&
            (/^(@nestjs\/|typeorm(?:\/|$))/.test(spec) ||
              /(?:application|infrastructure|presentation)/.test(spec))) ||
          (normalized.includes('/src/application/') &&
            (/^(@nestjs\/|typeorm(?:\/|$))/.test(spec) ||
              /(?:infrastructure|presentation)/.test(spec)))
        ) {
          console.error(`Outward layer dependency: ${path}: ${spec}`);
          errors++;
        }
        if (crossesService(path, spec)) {
          console.error(`Cross-service import: ${path}: ${spec}`);
          errors++;
        }
      }
    }
  }
}
walk('services');
process.exitCode = errors ? 1 : 0;
