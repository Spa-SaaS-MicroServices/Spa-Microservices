import type { components } from '@spa/contracts/identity';
import { http } from '../../lib/http';
export const authApi = {
  profile: () => http<components['schemas']['Profile']>('/identity/me/profile'),
  updateProfile: (input: components['schemas']['ProfileInput'], key: string) =>
    http<components['schemas']['Profile']>('/identity/me/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(input),
    }),
};
