import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * DB2 (ADR13): chặn trùng tên để lễ tân/quản lý phân biệt được dữ liệu master.
 * - resource: tên duy nhất trong một chi nhánh (không phân biệt hoa thường, kể cả tài nguyên đã
 *   ẩn — hiện lại cái cũ thay vì tạo trùng).
 * - service: tên duy nhất trong một tenant, cùng quy ước với service_category/resource_type.
 * Tên đã được trim ở domain nên lower(name) đủ. Không đổi shape API/event: vi phạm trả 409 đã có
 * trong contract. Dữ liệu cũ bị trùng thì migration dừng, không tự đổi tên (không bịa dữ liệu);
 * owner đổi tên qua API rồi chạy lại. down() chỉ bỏ index, lossless.
 */
export class UniqueCatalogNames1797760327266 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`SET LOCAL statement_timeout = '60s'`);
    // CREATE UNIQUE INDEX kiểm mọi dòng, không bị RLS lọc, nên tự phát hiện dữ liệu trùng.
    await unique(
      queryRunner,
      'CREATE UNIQUE INDEX resource_branch_name ON resource(tenant_id, branch_id, lower(name))',
      'Có tài nguyên trùng tên trong cùng chi nhánh; đổi tên rồi chạy lại migration',
    );
    await unique(
      queryRunner,
      'CREATE UNIQUE INDEX service_name ON service(tenant_id, lower(name))',
      'Có dịch vụ trùng tên trong cùng spa; đổi tên rồi chạy lại migration',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query('DROP INDEX IF EXISTS service_name');
    await queryRunner.query('DROP INDEX IF EXISTS resource_branch_name');
  }
}

async function unique(queryRunner: QueryRunner, sql: string, message: string) {
  try {
    await queryRunner.query(sql);
  } catch (error) {
    const code = (error as { driverError?: { code?: string } }).driverError?.code;
    if (code === '23505') throw new Error(message);
    throw error;
  }
}
