import test from 'node:test';
import assert from 'node:assert/strict';
import { crossesService } from './boundary-rules.mjs';
test('boundary resolves relative paths and accepts own identity-service module', () => {
  assert.equal(
    crossesService(
      'services/identity-service/src/presentation/app.ts',
      '../application/identity-service',
    ),
    false,
  );
  assert.equal(crossesService('services/identity-service/src/main.ts', '..'), false);
  assert.equal(
    crossesService('services/identity-service/src/main.ts', '../../booking-service/src/main'),
    true,
  );
  assert.equal(
    crossesService('services/identity-service/src/main.ts', '@spa/booking-service'),
    true,
  );
  assert.equal(
    crossesService('services/identity-service/src/main.ts', '@spa/contracts/identity'),
    false,
  );
});
