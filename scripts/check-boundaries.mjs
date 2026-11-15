import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
let errors = 0;
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !['node_modules', 'dist'].includes(entry.name)) walk(path);
    else if (/\.(ts|tsx|mjs)$/.test(entry.name)) {
      const text = readFileSync(path, 'utf8');
      for (const match of text.matchAll(/(?:from\s*|import\s*\(|require\s*\()(['"])([^'"]+)\1/g)) {
        const spec = match[2];
        if (
          (spec.startsWith('@spa/') &&
            spec !== '@spa/contracts' &&
            !spec.startsWith('@spa/contracts/')) ||
          /\.\.\/.*(?:-service|services\/)/.test(spec)
        ) {
          console.error(`Cross-service import: ${path}: ${spec}`);
          errors++;
        }
      }
    }
  }
}
walk('services');
process.exitCode = errors ? 1 : 0;
