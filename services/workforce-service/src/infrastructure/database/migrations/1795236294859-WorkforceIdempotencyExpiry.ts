import type { MigrationInterface, QueryRunner } from 'typeorm';

const timeouts = `
  SET LOCAL lock_timeout = '5s';
  SET LOCAL statement_timeout = '60s';
`;

// DB2 (grants). Actor RLS still limits writes; the repository only renews expired claims.
export const workforceIdempotencyExpirySql = [
  timeouts,
  'GRANT UPDATE (request_hash, expires_at) ON idempotency_record TO workforce_app;',
];

export class WorkforceIdempotencyExpiry1795236294859 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of workforceIdempotencyExpirySql) await queryRunner.query(sql);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(timeouts);
    await queryRunner.query(
      'REVOKE UPDATE (request_hash, expires_at) ON idempotency_record FROM workforce_app',
    );
  }
}
