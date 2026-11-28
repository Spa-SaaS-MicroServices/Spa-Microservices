import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { DataSource } from 'typeorm';
import { parseItemCompleted } from '../application/item-completed';
import { uuidV4Pattern } from '../domain/scheduling';
import { databaseOptions } from './database/config';
import { PostgresItemCompletionLedger } from './database/item-completion-ledger';

async function replay() {
  const { values } = parseArgs({
    options: {
      file: { type: 'string' },
      'actor-id': { type: 'string' },
      reason: { type: 'string' },
    },
  });
  const { file, 'actor-id': actorId, reason: suppliedReason } = values;
  const reason = suppliedReason?.trim();
  if (!file || !actorId || !uuidV4Pattern.test(actorId) || !reason || [...reason].length > 500) {
    throw new Error(
      'Cần --file, --actor-id UUID của người vận hành và --reason từ 1 đến 500 ký tự',
    );
  }
  const item = parseItemCompleted(JSON.parse(await readFile(file, 'utf8')));
  const db = await new DataSource(databaseOptions('runtime')).initialize();
  try {
    const ledger = new PostgresItemCompletionLedger(db);
    const outcome = await ledger.recordCompletion(item, {
      actorId: actorId.toLowerCase(),
      reason,
      requestId: randomUUID(),
    });
    console.log(JSON.stringify({ eventId: item.eventId, outcome }));
  } finally {
    await db.destroy();
  }
}

void replay().catch(() => {
  console.error(
    'Replay thất bại. Kiểm tra event v1 gốc, người vận hành, lý do, DB và migration Workforce',
  );
  process.exitCode = 1;
});
