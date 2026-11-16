import type { EntityManager } from 'typeorm';
import { buildCatalogPlanning, type CatalogPlanning } from '../../domain/catalog';
import {
  BranchRecord,
  RequirementRecord,
  ResourceRecord,
  ResourceTypeRecord,
  ServicePriceRecord,
  ServiceRecord,
} from './entities/records';

const nullableNumber = (value: string | null) => (value === null ? null : Number(value));

/**
 * Reads master data of one branch inside the caller's transaction (tenant context already set)
 * and builds the immutable snapshot. Price = base price effective at `priceAt` (P0: current).
 */
export async function buildSnapshotFromDatabase(
  manager: EntityManager,
  input: { tenantId: string; branchId: string; date: string; revision: number; priceAt: Date },
): Promise<CatalogPlanning | null> {
  const branch = await manager.findOneBy(BranchRecord, {
    tenantId: input.tenantId,
    id: input.branchId,
  });
  if (!branch) return null;
  // Inactive category hides its services; inactive resource type hides its resources and
  // makes any service requiring it unsellable that day.
  const services = await manager
    .getRepository(ServiceRecord)
    .createQueryBuilder('s')
    .leftJoin('service_category', 'c', 'c.tenant_id = s.tenant_id AND c.id = s.category_id')
    .where('s.tenant_id = :tenantId', { tenantId: input.tenantId })
    .andWhere('s.is_active = true')
    .andWhere('(s.category_id IS NULL OR c.is_active = true)')
    .orderBy('s.id', 'ASC')
    .getMany();
  const inactiveTypes = new Set(
    (
      await manager.find(ResourceTypeRecord, {
        where: { tenantId: input.tenantId, isActive: false },
        select: { id: true },
      })
    ).map((row) => row.id),
  );
  const prices = await manager
    .getRepository(ServicePriceRecord)
    .createQueryBuilder('p')
    .where('p.tenant_id = :tenantId', { tenantId: input.tenantId })
    .andWhere('p.effective_from <= :at', { at: input.priceAt })
    .andWhere('(p.effective_to IS NULL OR p.effective_to > :at)', { at: input.priceAt })
    .getMany();
  const requirements = await manager.find(RequirementRecord, {
    where: { tenantId: input.tenantId },
  });
  const resources = await manager.find(ResourceRecord, {
    where: { tenantId: input.tenantId, branchId: input.branchId, isActive: true },
  });
  const priceOf = new Map(prices.map((row) => [row.serviceId, Number(row.amount)]));
  const requirementsOf = new Map<string, { resourceTypeId: string; quantity: number }[]>();
  for (const row of requirements) {
    const list = requirementsOf.get(row.serviceId) ?? [];
    list.push({ resourceTypeId: row.resourceTypeId, quantity: row.quantity });
    requirementsOf.set(row.serviceId, list);
  }
  const sellable = (serviceId: string) =>
    priceOf.has(serviceId) &&
    (requirementsOf.get(serviceId) ?? []).every((req) => !inactiveTypes.has(req.resourceTypeId));
  return buildCatalogPlanning({
    branch: {
      id: branch.id,
      tenantId: branch.tenantId,
      name: branch.name,
      address: branch.address,
      lat: nullableNumber(branch.lat),
      lng: nullableNumber(branch.lng),
      openingHours: branch.openingHours,
      holidays: branch.holidays,
      isActive: branch.isActive,
    },
    date: input.date,
    revision: input.revision,
    // A service without an effective base price, or requiring an inactive resource type,
    // cannot be sold that day.
    services: services
      .filter((service) => sellable(service.id))
      .map((service) => ({
        id: service.id,
        name: service.name,
        durationMinutes: service.durationMinutes,
        unitPrice: priceOf.get(service.id) as number,
        commissionRate: nullableNumber(service.commissionRate),
        isActive: service.isActive,
        requirements: requirementsOf.get(service.id) ?? [],
      })),
    resources: resources
      .filter((row) => !inactiveTypes.has(row.typeId))
      .map((row) => ({
        id: row.id,
        tenantId: row.tenantId,
        branchId: row.branchId,
        typeId: row.typeId,
        name: row.name,
        status: row.status,
        isActive: row.isActive,
      })),
  });
}
