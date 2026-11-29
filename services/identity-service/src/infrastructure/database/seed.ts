import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { passwords } from '../security';
import { databaseOptions } from './config';
import { ProfileRecord, TenantRecord, UserRecord } from './entities/records';

const id = (prefix: string, n: number) =>
  `${prefix}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export async function seedIdentity(source: DataSource) {
  const passwordHash = await passwords.hash('Matkhau123');
  await source.transaction(async (manager) => {
    await manager.query(`INSERT INTO platform_plan(id,name,description,price,period_days,max_branches,max_staff)
      VALUES ('71000000-0000-4000-8000-000000000001','Cơ bản','Dành cho spa bắt đầu vận hành',299000,30,1,5),
      ('71000000-0000-4000-8000-000000000002','Phát triển','Dành cho hệ thống nhiều chi nhánh',799000,30,3,20)
      ON CONFLICT DO NOTHING`);
    const tenants = [
      { id: id('10', 1), name: 'An Nhiên', subdomain: 'an-nhien', status: 'ACTIVE' },
      { id: id('10', 2), name: 'Lotus', subdomain: 'lotus', status: 'ACTIVE' },
      { id: id('10', 3), name: 'Spa tạm đình chỉ', subdomain: 'suspended', status: 'SUSPENDED' },
    ];
    await manager
      .createQueryBuilder()
      .insert()
      .into(TenantRecord)
      .values(
        tenants.map((row) => ({
          ...row,
          status: row.status as TenantRecord['status'],
          taxRate: '0.0800',
          cancelWindowHours: 2,
        })),
      )
      .orIgnore()
      .execute();
    const users: Pick<UserRecord, 'email' | 'role' | 'tenantId' | 'branchId'>[] = [
      { email: 'superadmin@spasaas.vn', role: 'SUPER_ADMIN', tenantId: null, branchId: null },
      { email: 'owner@annhien.vn', role: 'TENANT_OWNER', tenantId: id('10', 1), branchId: null },
      {
        email: 'manager.q1@annhien.vn',
        role: 'BRANCH_MANAGER',
        tenantId: id('10', 1),
        branchId: id('20', 1),
      },
      {
        email: 'letan.q1@annhien.vn',
        role: 'RECEPTIONIST',
        tenantId: id('10', 1),
        branchId: id('20', 1),
      },
      { email: 'ktv.lan@annhien.vn', role: 'STAFF', tenantId: id('10', 1), branchId: id('20', 1) },
      { email: 'khach@example.com', role: 'CUSTOMER', tenantId: null, branchId: null },
      { email: 'owner@lotus.vn', role: 'TENANT_OWNER', tenantId: id('10', 2), branchId: null },
      {
        email: 'ktv.dispatch@annhien.vn',
        role: 'STAFF',
        tenantId: id('10', 1),
        branchId: id('20', 1),
      },
    ];
    await manager
      .createQueryBuilder()
      .insert()
      .into(UserRecord)
      .values(
        users.map((row, i) => ({
          ...row,
          id: id('90', i + 1),
          passwordHash,
          isActive: true,
          tokenVersion: 1,
        })),
      )
      .orIgnore()
      .execute();
    await manager
      .createQueryBuilder()
      .insert()
      .into(ProfileRecord)
      .values([
        {
          id: id('30', 1),
          userId: id('90', 6),
          fullName: 'Nguyễn An',
          phone: '0901234567',
          healthNotes: null,
        },
        {
          id: id('30', 2),
          userId: null,
          fullName: 'Khách vãng lai',
          phone: '0901234567',
          healthNotes: null,
        },
      ])
      .orIgnore()
      .execute();
  });
}
async function main() {
  if (process.env.ALLOW_DEMO_SEED !== 'true')
    throw new Error('Seed chỉ dành cho local/test: đặt ALLOW_DEMO_SEED=true');
  const source = new DataSource(databaseOptions('migration'));
  await source.initialize();
  try {
    await seedIdentity(source);
    console.log('Identity demo seed hoàn tất');
  } finally {
    await source.destroy();
  }
}
if (require.main === module)
  void main().catch(() => {
    console.error('Seed identity thất bại; kiểm tra cấu hình/database');
    process.exitCode = 1;
  });
