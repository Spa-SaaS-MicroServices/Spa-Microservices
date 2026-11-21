import type { FeatureRoute } from '../../lib/routes';
import { BookingNew } from './booking-wizard';
import { MyAppointmentDetail } from './my-appointment-detail';
import { MyAppointments } from './my-appointments';

// Web khách: x-roles CUSTOMER. /booking/new công khai để guest xem chi nhánh/dịch vụ/giờ trống
// (available-slots PUBLIC); giữ chỗ cần đăng nhập và quay lại qua returnTo giữ nguyên lựa chọn.
export const routes: readonly FeatureRoute[] = [
  { path: '/booking/new', roles: ['CUSTOMER'], public: true, render: () => <BookingNew /> },
  { path: '/booking/appointments', roles: ['CUSTOMER'], render: () => <MyAppointments /> },
  {
    path: '/booking/appointments/:id',
    roles: ['CUSTOMER'],
    render: ({ id }) => <MyAppointmentDetail key={id} appointmentId={id} />,
  },
];
