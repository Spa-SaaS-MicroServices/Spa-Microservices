import { portal } from '../../lib/auth';
import type { FeatureRoute, Role } from '../../lib/routes';
import { BranchesPage } from './branches';
import { PlanningPage } from './planning';
import { ResourcesPage } from './resources';
import { ServicesPage } from './services';
import { ServiceDetail, SpaDirectory, SpaPage } from './storefront';

// Route roles mirror docs/03-web-apps.md and catalog x-roles; the service re-checks everything.
const TO_BM: readonly Role[] = ['TENANT_OWNER', 'BRANCH_MANAGER'];
const TO_BM_RC: readonly Role[] = ['TENANT_OWNER', 'BRANCH_MANAGER', 'RECEPTIONIST'];

export const routes: readonly FeatureRoute[] =
  portal === 'ADMIN'
    ? [
        { path: '/catalog/branches', roles: TO_BM, render: () => <BranchesPage /> },
        { path: '/catalog/services', roles: TO_BM_RC, render: () => <ServicesPage /> },
        { path: '/catalog/resources', roles: TO_BM, render: () => <ResourcesPage /> },
        { path: '/catalog/planning', roles: TO_BM, render: () => <PlanningPage /> },
      ]
    : [
        { path: '/', roles: [], public: true, render: () => <SpaDirectory /> },
        {
          path: '/spas/:tenantId',
          roles: [],
          public: true,
          render: ({ tenantId }) => <SpaPage key={tenantId} tenantId={tenantId} />,
        },
        {
          path: '/spas/:tenantId/services/:serviceId',
          roles: [],
          public: true,
          render: ({ tenantId, serviceId }) => (
            <ServiceDetail
              key={`${tenantId}/${serviceId}`}
              tenantId={tenantId}
              serviceId={serviceId}
            />
          ),
        },
      ];
