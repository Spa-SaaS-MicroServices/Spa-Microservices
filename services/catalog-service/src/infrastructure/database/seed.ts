import 'reflect-metadata';
import { DataSource, type EntityManager } from 'typeorm';
import { addDays, normalizeBranch, vietnamToday } from '../../domain/catalog';
import { databaseOptions } from './config';
import {
  BranchRecord,
  CategoryRecord,
  PlanningDayRecord,
  RequirementRecord,
  ResourceRecord,
  ResourceTypeRecord,
  ServicePriceRecord,
  ServiceRecord,
} from './entities/records';
import { buildSnapshotFromDatabase } from './planning-source';

/** Fixture IDs follow docs/04 §2; prefixes 41/42/61/62 are catalog-only helper rows. */
export const id = (prefix: string, n: number) =>
  `${prefix}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TENANT_A = id('10', 1);
const TENANT_B = id('10', 2);
const OWNER = { [TENANT_A]: id('90', 2), [TENANT_B]: id('90', 7) };
// Fixed past instant so the seeded base price is deterministic and effective for D, D+1.
const PRICE_FROM = new Date('2026-01-01T00:00:00Z');
const everyDay = (open: string, close: string) =>
  [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, open, close }));

export function catalogFixture(now: Date = new Date()) {
  const d = addDays(vietnamToday(now), 1);
  const holidays = [addDays(d, 2)];
  const branch = (n: number, tenantId: string, name: string, address: string) => ({
    id: id('20', n),
    tenantId,
    ...normalizeBranch({
      name,
      address,
      lat: null,
      lng: null,
      openingHours: everyDay('09:00', '18:00'),
      holidays,
    }),
    isActive: true,
  });
  return {
    publishDates: [d, addDays(d, 1)],
    branches: [
      branch(1, TENANT_A, 'An Nhiên Quận 1', '12 Lê Lợi, Quận 1, TP.HCM'),
      branch(2, TENANT_A, 'An Nhiên Quận 3', '45 Võ Văn Tần, Quận 3, TP.HCM'),
      branch(3, TENANT_B, 'Lotus Hoàn Kiếm', '8 Hàng Bài, Hoàn Kiếm, Hà Nội'),
    ],
    categories: [
      { id: id('41', 1), tenantId: TENANT_A, name: 'Massage', isActive: true },
      { id: id('41', 2), tenantId: TENANT_A, name: 'Chăm sóc da', isActive: true },
      { id: id('41', 3), tenantId: TENANT_B, name: 'Massage', isActive: true },
    ],
    services: [
      {
        id: id('40', 1),
        tenantId: TENANT_A,
        categoryId: id('41', 1),
        name: 'Massage thư giãn 60 phút',
        description: 'Massage toàn thân với tinh dầu.',
        imageUrl: null,
        durationMinutes: 60,
        commissionRate: '0.0500',
        isActive: true,
        price: 500000,
      },
      {
        id: id('40', 2),
        tenantId: TENANT_A,
        categoryId: id('41', 2),
        name: 'Chăm sóc da cơ bản',
        description: 'Làm sạch và dưỡng ẩm da mặt.',
        imageUrl: null,
        durationMinutes: 45,
        commissionRate: null,
        isActive: true,
        price: 300000,
      },
      {
        id: id('40', 3),
        tenantId: TENANT_B,
        categoryId: id('41', 3),
        name: 'Massage đá nóng',
        description: null,
        imageUrl: null,
        durationMinutes: 60,
        commissionRate: '0.0500',
        isActive: true,
        price: 450000,
      },
    ],
    resourceTypes: [
      { id: id('61', 1), tenantId: TENANT_A, name: 'Phòng trị liệu', isActive: true },
      { id: id('61', 2), tenantId: TENANT_A, name: 'Máy chăm sóc da', isActive: true },
      { id: id('61', 3), tenantId: TENANT_B, name: 'Phòng trị liệu', isActive: true },
    ],
    resources: [
      // One room shared by both tenant A services at A1 to exercise occupancy races.
      { id: id('60', 1), branchId: id('20', 1), typeId: id('61', 1), name: 'Phòng 101' },
      { id: id('60', 2), branchId: id('20', 1), typeId: id('61', 2), name: 'Máy chăm sóc da 1' },
      { id: id('60', 3), branchId: id('20', 2), typeId: id('61', 1), name: 'Phòng 201' },
      { id: id('60', 4), branchId: id('20', 3), typeId: id('61', 3), name: 'Phòng Sen' },
    ].map((row, i) => ({
      ...row,
      tenantId: i < 3 ? TENANT_A : TENANT_B,
      status: 'AVAILABLE' as const,
      isActive: true,
    })),
    requirements: [
      { id: id('62', 1), serviceId: id('40', 1), resourceTypeId: id('61', 1), quantity: 1 },
      { id: id('62', 2), serviceId: id('40', 2), resourceTypeId: id('61', 1), quantity: 1 },
      { id: id('62', 3), serviceId: id('40', 2), resourceTypeId: id('61', 2), quantity: 1 },
      { id: id('62', 4), serviceId: id('40', 3), resourceTypeId: id('61', 3), quantity: 1 },
    ].map((row, i) => ({ ...row, tenantId: i < 3 ? TENANT_A : TENANT_B })),
  };
}

async function insertIgnore(manager: EntityManager, target: Function, values: object[]) {
  if (values.length)
    await manager.createQueryBuilder().insert().into(target).values(values).orIgnore().execute();
}

/** Idempotent local/test fixture: never overwrites rows that already exist. */
export async function seedCatalog(source: DataSource, now: Date = new Date()) {
  const fixture = catalogFixture(now);
  for (const tenantId of [TENANT_A, TENANT_B]) {
    const mine = <T extends { tenantId: string }>(rows: T[]) =>
      rows.filter((row) => row.tenantId === tenantId);
    await source.transaction(async (manager) => {
      // Explicit tenant context so seed also works under FORCE RLS with a non-superuser.
      await manager.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      await insertIgnore(
        manager,
        BranchRecord,
        mine(fixture.branches).map((row) => ({
          ...row,
          lat: row.lat === null ? null : String(row.lat),
          lng: row.lng === null ? null : String(row.lng),
        })),
      );
      await insertIgnore(manager, CategoryRecord, mine(fixture.categories));
      await insertIgnore(
        manager,
        ServiceRecord,
        mine(fixture.services).map(({ price: _price, ...row }) => row),
      );
      await insertIgnore(
        manager,
        ServicePriceRecord,
        mine(fixture.services).map((row) => ({
          id: id('42', Number(row.id.slice(-1))),
          tenantId,
          serviceId: row.id,
          amount: String(row.price),
          effectiveFrom: PRICE_FROM,
          effectiveTo: null,
          changedBy: OWNER[tenantId],
        })),
      );
      await insertIgnore(manager, ResourceTypeRecord, mine(fixture.resourceTypes));
      await insertIgnore(manager, ResourceRecord, mine(fixture.resources));
      await insertIgnore(manager, RequirementRecord, mine(fixture.requirements));
      for (const branch of mine(fixture.branches))
        for (const date of fixture.publishDates) {
          const snapshot = await buildSnapshotFromDatabase(manager, {
            tenantId,
            branchId: branch.id,
            date,
            revision: 1,
            priceAt: now,
          });
          if (!snapshot) throw new Error('Thiếu chi nhánh fixture');
          await manager
            .createQueryBuilder()
            .insert()
            .into(PlanningDayRecord)
            .values({ tenantId, branchId: branch.id, localDate: date, revision: 1, snapshot })
            .orIgnore()
            .execute();
        }
    });
  }
  return fixture;
}

async function main() {
  if (process.env.ALLOW_DEMO_SEED !== 'true')
    throw new Error('Seed chỉ dành cho local/test: đặt ALLOW_DEMO_SEED=true');
  const source = new DataSource(databaseOptions('migration'));
  await source.initialize();
  try {
    // SEED_NOW (ISO) pins "today" so a harness and its tests agree across midnight (VN).
    const now = process.env.SEED_NOW ? new Date(process.env.SEED_NOW) : new Date();
    if (Number.isNaN(now.getTime())) throw new Error('SEED_NOW không hợp lệ');
    const fixture = await seedCatalog(source, now);
    console.log(`Catalog demo seed hoàn tất; đã publish ${fixture.publishDates.join(', ')}`);
  } finally {
    await source.destroy();
  }
}
if (require.main === module)
  void main().catch(() => {
    console.error('Seed catalog thất bại; kiểm tra cấu hình/database');
    process.exitCode = 1;
  });
