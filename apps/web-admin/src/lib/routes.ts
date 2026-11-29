import type { ReactNode } from 'react';
import type { components } from '@spa/contracts/identity';

export type Role = components['schemas']['User']['role'];
export interface FeatureRoute {
  path: string;
  roles: readonly Role[];
  public?: boolean;
  render: (params: Record<string, string>) => ReactNode;
}
export interface FeatureModule {
  routes: readonly FeatureRoute[];
}

// Vite resolves existing modules at build time. Owners add their routes.tsx independently.
const modules = import.meta.glob<FeatureModule>('../features/*/routes.tsx', { eager: true });
const owners = new Set(['auth', 'catalog', 'workforce', 'booking', 'checkout', 'platform']);
export const featureRoutes: readonly FeatureRoute[] = Object.entries(modules).flatMap(
  ([path, module]) => {
    const feature = path.split('/')[2];
    return owners.has(feature) ? [...module.routes] : [];
  },
);

export function matchRoute(pathname: string) {
  for (const route of featureRoutes) {
    const names: string[] = [];
    const pattern = route.path
      .split('/')
      .map((part) => {
        if (part.startsWith(':')) {
          names.push(part.slice(1));
          return '([^/]+)';
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    const match = new RegExp(`^${pattern}/?$`).exec(pathname);
    if (!match) continue;
    try {
      return {
        route,
        params: Object.fromEntries(
          names.map((name, i) => [name, decodeURIComponent(match[i + 1])]),
        ),
      };
    } catch {
      return null;
    }
  }
  return null;
}
