import type { components, operations } from '@spa/contracts/catalog';
import { http } from '../../lib/http';

// Typed public catalog adapter for web-client (guest/CUSTOMER). No commission fields exist here.
type Ok<Op extends keyof operations> = operations[Op]['responses'] extends {
  200: { content: { 'application/json': infer T } };
}
  ? T
  : never;
export type PublicService = components['schemas']['PublicService'];
export type PublicBranchPage = Ok<'publicBranches'>;
export type PublicServicePage = Ok<'publicServices'>;

export function withQuery(path: string, query: object = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}
const id = (value: string) => encodeURIComponent(value);
const tenantPath = (tenantId: string) => `/catalog/public/tenants/${id(tenantId)}`;

export const publicCatalogApi = {
  branches: (tenantId: string, query: { page?: number; pageSize?: number } = {}) =>
    http<PublicBranchPage>(withQuery(`${tenantPath(tenantId)}/branches`, query)),
  services: (
    tenantId: string,
    query: { branchId: string; q?: string; page?: number; pageSize?: number },
  ) => http<PublicServicePage>(withQuery(`${tenantPath(tenantId)}/services`, query)),
  service: (tenantId: string, serviceId: string, branchId: string) =>
    http<PublicService>(
      withQuery(`${tenantPath(tenantId)}/services/${id(serviceId)}`, { branchId }),
    ),
};
