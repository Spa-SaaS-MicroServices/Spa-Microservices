import type { ReactNode } from 'react';
import { useAuth } from '../../lib/auth';
import type { FeatureRoute, Role } from '../../lib/routes';
import { CommissionsPage, MyCommissions } from './commissions';
import { MySchedule } from './my-schedule';
import { ShiftsPage } from './shifts';
import { StaffPage } from './staff';
import { ErrorNotice } from './ui';

const managers = ['TENANT_OWNER', 'BRANCH_MANAGER'] as const satisfies readonly Role[];
const staff = ['STAFF'] as const satisfies readonly Role[];

function Scoped({
  children,
}: {
  children: (scope: { tenantId: string; home?: string }) => ReactNode;
}) {
  const { user } = useAuth();
  if (!user?.tenantId || (user.role === 'BRANCH_MANAGER' && !user.branchId)) {
    return <ErrorNotice message="Tài khoản chưa được gắn phạm vi làm việc." />;
  }
  const home = user.role === 'TENANT_OWNER' ? undefined : (user.branchId ?? undefined);
  return (
    <div key={`${user.tenantId}/${user.id}/${user.role}/${home ?? ''}`}>
      {children({ tenantId: user.tenantId, home })}
    </div>
  );
}

export const routes: readonly FeatureRoute[] = [
  {
    path: '/workforce/staff',
    roles: managers,
    render: () => <Scoped>{(scope) => <StaffPage {...scope} />}</Scoped>,
  },
  {
    path: '/workforce/shifts',
    roles: managers,
    render: () => <Scoped>{(scope) => <ShiftsPage {...scope} />}</Scoped>,
  },
  {
    path: '/workforce/commissions',
    roles: managers,
    render: () => <Scoped>{({ home }) => <CommissionsPage home={home} />}</Scoped>,
  },
  {
    path: '/my-schedule',
    roles: staff,
    render: () => <Scoped>{(scope) => <MySchedule {...scope} />}</Scoped>,
  },
  {
    path: '/my-commissions',
    roles: staff,
    render: () => <Scoped>{({ tenantId }) => <MyCommissions tenantId={tenantId} />}</Scoped>,
  },
];
