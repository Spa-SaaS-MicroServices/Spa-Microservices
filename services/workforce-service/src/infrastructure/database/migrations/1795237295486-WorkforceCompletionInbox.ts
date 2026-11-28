import type { MigrationInterface, QueryRunner } from 'typeorm';

const timeouts = `
  SET LOCAL lock_timeout = '5s';
  SET LOCAL statement_timeout = '60s';
`;

// DB2. Track completed items even when the rate produces no commission row.
export const workforceCompletionInboxSql = [
  timeouts,
  `ALTER TABLE inbox_event
     ADD COLUMN appointment_item_id uuid,
     ADD COLUMN staff_id uuid,
     ADD CONSTRAINT workforce_inbox_item_scope CHECK ((appointment_item_id IS NULL) = (staff_id IS NULL)),
     ADD CONSTRAINT workforce_inbox_staff_fk FOREIGN KEY (tenant_id, staff_id)
       REFERENCES staff_profile (tenant_id, id);
   CREATE UNIQUE INDEX workforce_inbox_completed_item ON inbox_event (tenant_id, consumer, appointment_item_id)
     WHERE appointment_item_id IS NOT NULL;`,
];

export class WorkforceCompletionInbox1795237295486 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of workforceCompletionInboxSql) await queryRunner.query(sql);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(timeouts);
    await queryRunner.query('SET LOCAL row_security = off');
    await queryRunner.query('LOCK TABLE inbox_event IN ACCESS EXCLUSIVE MODE');
    const [row] = await queryRunner.query(
      'SELECT EXISTS (SELECT 1 FROM inbox_event WHERE appointment_item_id IS NOT NULL) AS populated',
    );
    if (row.populated)
      throw new Error('Inbox Workforce đã ghi item; dùng forward-fix hoặc restore đã review');
    await queryRunner.query(
      `DROP INDEX workforce_inbox_completed_item;
       ALTER TABLE inbox_event DROP CONSTRAINT workforce_inbox_staff_fk,
         DROP CONSTRAINT workforce_inbox_item_scope, DROP COLUMN appointment_item_id, DROP COLUMN staff_id;`,
    );
  }
}
