import type { components, operations } from '@spa/contracts/catalog';
import type { components as identity, operations as identityOps } from '@spa/contracts/identity';
import { http } from '../../lib/http';

// Typed catalog adapter (same file in web-admin and web-client). Gateway-relative paths.
type Schemas = components['schemas'];
type Ok<Op extends keyof operations> = operations[Op]['responses'] extends {
  200: { content: { 'application/json': infer T } };
}
  ? T
  : never;
export type Branch = Schemas['Branch'];
export type BranchInput = Schemas['BranchInput'];
export type OpeningWindow = Schemas['OpeningWindow'];
export type Service = Schemas['Service'];
export type ServiceInput = Schemas['ServiceInput'];
export type Named = Schemas['Named'];
export type Resource = Schemas['Resource'];
export type ResourceInput = Schemas['ResourceInput'];
export type Requirements = Schemas['Requirements'];
export type PublishedDay = Schemas['PublishedDay'];
export type PublicService = Schemas['PublicService'];
export type Tenant = identity['schemas']['Tenant'];
export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}
export interface ListQuery {
  page?: number;
  pageSize?: number;
  branchId?: string;
  q?: string;
}

export function withQuery(path: string, query: object = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}
const id = (value: string) => encodeURIComponent(value);
const send = <T>(method: 'POST' | 'PUT' | 'PATCH', path: string, body: unknown, key: string) =>
  http<T>(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });

/** Staff portal (TO/BM/RC). Server re-checks every role/branch scope. */
export const catalogApi = {
  listBranches: (query?: ListQuery) =>
    http<Ok<'listBranches'>>(withQuery('/catalog/branches', query)),
  createBranch: (input: BranchInput, key: string) =>
    send<Branch>('POST', '/catalog/branches', input, key),
  updateBranch: (branchId: string, input: BranchInput, key: string) =>
    send<Branch>('PUT', `/catalog/branches/${id(branchId)}`, input, key),
  setBranchActive: (branchId: string, isActive: boolean, key: string) =>
    send<Branch>('PATCH', `/catalog/branches/${id(branchId)}/active`, { isActive }, key),

  listCategories: (query?: ListQuery) =>
    http<Ok<'listServiceCategories'>>(withQuery('/catalog/service-categories', query)),
  createCategory: (name: string, key: string) =>
    send<Named>('POST', '/catalog/service-categories', { name }, key),
  updateCategory: (categoryId: string, name: string, key: string) =>
    send<Named>('PUT', `/catalog/service-categories/${id(categoryId)}`, { name }, key),
  setCategoryActive: (categoryId: string, isActive: boolean, key: string) =>
    send<Named>('PATCH', `/catalog/service-categories/${id(categoryId)}/active`, { isActive }, key),

  listServices: (query?: ListQuery) =>
    http<Ok<'listServices'>>(withQuery('/catalog/services', query)),
  createService: (input: ServiceInput, key: string) =>
    send<Service>('POST', '/catalog/services', input, key),
  updateService: (serviceId: string, input: ServiceInput, key: string) =>
    send<Service>('PUT', `/catalog/services/${id(serviceId)}`, input, key),
  setServiceActive: (serviceId: string, isActive: boolean, key: string) =>
    send<Service>('PATCH', `/catalog/services/${id(serviceId)}/active`, { isActive }, key),
  getRequirements: (serviceId: string) =>
    http<Requirements>(`/catalog/services/${id(serviceId)}/resource-requirements`),
  setRequirements: (serviceId: string, input: Requirements, key: string) =>
    send<Requirements>(
      'PUT',
      `/catalog/services/${id(serviceId)}/resource-requirements`,
      input,
      key,
    ),

  listResourceTypes: (query?: ListQuery) =>
    http<Ok<'listResourceTypes'>>(withQuery('/catalog/resource-types', query)),
  createResourceType: (name: string, key: string) =>
    send<Named>('POST', '/catalog/resource-types', { name }, key),
  updateResourceType: (typeId: string, name: string, key: string) =>
    send<Named>('PUT', `/catalog/resource-types/${id(typeId)}`, { name }, key),
  setResourceTypeActive: (typeId: string, isActive: boolean, key: string) =>
    send<Named>('PATCH', `/catalog/resource-types/${id(typeId)}/active`, { isActive }, key),

  listResources: (query?: ListQuery) =>
    http<Ok<'listResources'>>(withQuery('/catalog/resources', query)),
  /** Mọi tài nguyên (kể cả đã ẩn) trong phạm vi, đọc lần lượt từng trang 100 (tối đa contract). */
  async listAllResources(branchId?: string): Promise<Resource[]> {
    const items: Resource[] = [];
    for (let page = 1; ; page++) {
      const result = await catalogApi.listResources({ branchId, page, pageSize: 100 });
      items.push(...result.items);
      if (result.items.length === 0 || items.length >= result.total) return items;
    }
  },
  createResource: (input: ResourceInput, key: string) =>
    send<Resource>('POST', '/catalog/resources', input, key),
  updateResource: (resourceId: string, input: ResourceInput, key: string) =>
    send<Resource>('PUT', `/catalog/resources/${id(resourceId)}`, input, key),
  setResourceActive: (resourceId: string, isActive: boolean, key: string) =>
    send<Resource>('PATCH', `/catalog/resources/${id(resourceId)}/active`, { isActive }, key),
  setResourceStatus: (resourceId: string, status: Resource['status'], key: string) =>
    send<Resource>('PATCH', `/catalog/resources/${id(resourceId)}/status`, { status }, key),

  publishDay: (branchId: string, date: string, key: string) =>
    send<PublishedDay>('POST', `/catalog/branches/${id(branchId)}/planning-days`, { date }, key),
  listPublishedDays: (
    branchId: string,
    query: { from: string; to: string; page?: number; pageSize?: number },
  ) =>
    http<Ok<'listCatalogDays'>>(
      withQuery(`/catalog/branches/${id(branchId)}/planning-days`, query),
    ),
};

const tenantPath = (tenantId: string) => `/catalog/public/tenants/${id(tenantId)}`;
/** Guest/CUSTOMER storefront. No commission fields exist in these schemas. */
export const publicCatalogApi = {
  spas: (query: { page?: number; pageSize?: number } = {}) =>
    http<identityOps['listPublicTenants']['responses'][200]['content']['application/json']>(
      withQuery('/identity/public/tenants', query),
    ),
  branches: (tenantId: string, query: { page?: number; pageSize?: number } = {}) =>
    http<Ok<'publicBranches'>>(withQuery(`${tenantPath(tenantId)}/branches`, query)),
  services: (
    tenantId: string,
    query: { branchId: string; q?: string; page?: number; pageSize?: number },
  ) => http<Ok<'publicServices'>>(withQuery(`${tenantPath(tenantId)}/services`, query)),
  service: (tenantId: string, serviceId: string, branchId: string) =>
    http<PublicService>(
      withQuery(`${tenantPath(tenantId)}/services/${id(serviceId)}`, { branchId }),
    ),
};
