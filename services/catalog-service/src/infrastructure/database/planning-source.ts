import type { EntityManager } from 'typeorm';
import { buildCatalogPlanning, type CatalogPlanning } from '../../domain/catalog';
import {
  BranchRecord,
  RequirementRecord,
  ResourceRecord,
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
  const services = await manager.find(ServiceRecord, {
    where: { tenantId: input.tenantId, isActive: true },
    order: { id: 'ASC' },
  });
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
    // A service without an effective base price cannot be sold that day.
    services: services
      .filter((service) => priceOf.has(service.id))
      .map((service) => ({
        id: service.id,
        name: service.name,
        durationMinutes: service.durationMinutes,
        unitPrice: priceOf.get(service.id) as number,
        commissionRate: nullableNumber(service.commissionRate),
        isActive: service.isActive,
        requirements: requirements
          .filter((row) => row.serviceId === service.id)
          .map((row) => ({ resourceTypeId: row.resourceTypeId, quantity: row.quantity })),
      })),
    resources: resources.map((row) => ({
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
