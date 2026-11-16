import { dirname, resolve, sep } from 'node:path';
export function crossesService(file, spec) {
  if (spec.startsWith('@spa/'))
    return spec !== '@spa/contracts' && !spec.startsWith('@spa/contracts/');
  if (!spec.startsWith('.')) return false;
  const normalized = file.replace(/\\/g, '/');
  const service = normalized.match(/^services\/([^/]+)\//)?.[1];
  if (!service) return false;
  const target = resolve(dirname(file), spec);
  return (
    target.startsWith(resolve('services') + sep) &&
    target !== resolve('services', service) &&
    !target.startsWith(resolve('services', service) + sep)
  );
}
