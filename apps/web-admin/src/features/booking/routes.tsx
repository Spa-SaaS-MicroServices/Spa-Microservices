import { Fragment, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { useAuth } from '../../lib/auth';
import type { FeatureRoute, Role } from '../../lib/routes';
import { AppointmentDetail } from './appointment-detail';
import { BookingCalendar } from './calendar';
import { CounterBooking } from './counter-booking';

// x-roles của contract booking: calendar/chi tiết/lifecycle cho BM/RC; đặt hộ chỉ RECEPTIONIST.
// TO không vận hành quầy (baseline A07). Route chỉ là phân quyền UI, service vẫn tự kiểm.
export const COUNTER_ROLES: readonly Role[] = ['BRANCH_MANAGER', 'RECEPTIONIST'];
export const FRONT_DESK_BOOKING_ROLES: readonly Role[] = ['RECEPTIONIST'];

/** Chi nhánh và tenant lấy từ phiên (JWT), không từ URL. */
function WithCounter({
  children,
}: {
  children: (scope: { tenantId: string; branchId: string; role: Role }) => ReactNode;
}) {
  const { user } = useAuth();
  if (!user?.branchId || !user.tenantId)
    return (
      <Alert variant="destructive">
        <CircleAlert />
        <span>Tài khoản chưa được gắn với chi nhánh nên chưa thể vận hành lịch hẹn.</span>
      </Alert>
    );
  return (
    <Fragment key={`${user.id}/${user.tenantId}/${user.branchId}/${user.role}`}>
      {children({ tenantId: user.tenantId, branchId: user.branchId, role: user.role })}
    </Fragment>
  );
}

export const routes: readonly FeatureRoute[] = [
  {
    path: '/booking/calendar',
    roles: COUNTER_ROLES,
    render: () => (
      <WithCounter>
        {({ branchId, role }) => (
          <BookingCalendar branchId={branchId} canBook={FRONT_DESK_BOOKING_ROLES.includes(role)} />
        )}
      </WithCounter>
    ),
  },
  {
    path: '/booking/new',
    roles: FRONT_DESK_BOOKING_ROLES,
    render: () => (
      <WithCounter>
        {({ tenantId, branchId }) => <CounterBooking tenantId={tenantId} branchId={branchId} />}
      </WithCounter>
    ),
  },
  {
    path: '/booking/appointments/:id',
    roles: COUNTER_ROLES,
    render: ({ id }) => (
      <WithCounter>
        {({ branchId }) => <AppointmentDetail key={id} branchId={branchId} appointmentId={id} />}
      </WithCounter>
    ),
  },
];
