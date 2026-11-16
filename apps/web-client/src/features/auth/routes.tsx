import { portal } from '../../lib/auth';
import type { FeatureRoute } from '../../lib/routes';
import { Login, Register } from './sign-in';
import { Profile } from './profile';
export const routes: readonly FeatureRoute[] = [
  { path: '/login', roles: [], public: true, render: () => <Login /> },
  ...(portal === 'CUSTOMER'
    ? [
        { path: '/register', roles: [], public: true, render: () => <Register /> },
        { path: '/profile', roles: ['CUSTOMER'] as const, render: () => <Profile /> },
      ]
    : []),
];
