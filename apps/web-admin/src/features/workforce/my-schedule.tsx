import { useState } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { bookingAdminApi, type AssignedAppointmentItem, type ItemStatus } from '../booking/api';
import { allPages, workforceApi, workforceDirectory, type BranchName } from './api';
import { branchName, dateText, localTime, today, weekOf } from './format';
import { useMutation, useResource } from './state';
import {
  Empty,
  ErrorNotice,
  Pager,
  Resource,
  WeekPicker,
  heading,
  outlineBadge,
  row,
  rowList,
} from './ui';

const itemStatusLabels: Record<AssignedAppointmentItem['status'], string> = {
  PENDING: 'Chờ thực hiện',
  IN_PROGRESS: 'Đang thực hiện',
  DONE: 'Đã hoàn tất',
  CANCELLED: 'Đã hủy',
};
const appointmentStatusLabels: Record<AssignedAppointmentItem['appointmentStatus'], string> = {
  CONFIRMED: 'Lịch đã xác nhận',
  IN_PROGRESS: 'Khách đã đến',
  COMPLETED: 'Lịch đã hoàn tất',
  CANCELLED: 'Lịch đã hủy',
  NO_SHOW: 'Khách không đến',
};

export function MySchedule({ tenantId, home }: { tenantId: string; home?: string }) {
  const [range, setRange] = useState(() => weekOf(today()));
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState('');
  const branches = useResource(tenantId, () => workforceDirectory.publicBranches(tenantId));
  const shifts = useResource(range.from, () =>
    allPages((pagination) => workforceApi.myShifts({ ...range, ...pagination })),
  );
  const booked = useResource(`${range.from}/${page}`, () =>
    bookingAdminApi.myItems({ ...range, page }),
  );
  const names = branches.state.status === 'ready' ? branches.state.data : [];

  return (
    <div className="space-y-5">
      <h1 className={heading}>Lịch của tôi</h1>
      <WeekPicker
        range={range}
        onChange={(date) => {
          setRange(weekOf(date));
          setPage(1);
          setNotice('');
        }}
      />
      {notice && (
        <p role="status" className="text-sm text-primary">
          {notice}
        </p>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Ca làm việc</CardTitle>
        </CardHeader>
        <CardContent>
          <Resource resource={shifts} loading="Đang tải ca của bạn…">
            {(items) =>
              items.length ? (
                <ul className={rowList}>
                  {[...items]
                    .sort((a, b) => a.startAt.localeCompare(b.startAt))
                    .map((shift) => (
                      <li className={row} key={shift.id}>
                        <div className="min-w-0 space-y-1">
                          <p className="break-words font-semibold">
                            {branchName(names, shift.branchId)}
                          </p>
                          <p className="text-sm text-muted-foreground">
                            {dateText(shift.date)} · {localTime(shift.startAt)} –{' '}
                            {localTime(shift.endAt)}
                          </p>
                        </div>
                        {home && shift.branchId !== home && <Badge>Điều động</Badge>}
                      </li>
                    ))}
                </ul>
              ) : (
                <Empty>Bạn chưa có ca làm trong tuần này.</Empty>
              )
            }
          </Resource>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Dịch vụ được phân công</CardTitle>
        </CardHeader>
        <CardContent>
          <Resource resource={booked} loading="Đang tải lịch hẹn được phân công…">
            {(data) => (
              <>
                {!data.items.length && (
                  <Empty>Bạn chưa được phân công dịch vụ nào trong tuần này.</Empty>
                )}
                <ul className={rowList}>
                  {data.items.map((item) => (
                    <AssignedItem
                      key={item.id}
                      item={item}
                      branches={names}
                      onUpdated={(status) => {
                        setNotice(
                          status === 'DONE' ? 'Đã hoàn tất dịch vụ.' : 'Đã bắt đầu dịch vụ.',
                        );
                        booked.reload();
                      }}
                    />
                  ))}
                </ul>
                <Pager data={data} onPage={setPage} />
              </>
            )}
          </Resource>
        </CardContent>
      </Card>
    </div>
  );
}

function AssignedItem({
  item,
  branches,
  onUpdated,
}: {
  item: AssignedAppointmentItem;
  branches: BranchName[];
  onUpdated: (status: ItemStatus) => void;
}) {
  const mutation = useMutation();
  const transitions = {
    PENDING: 'IN_PROGRESS',
    IN_PROGRESS: 'DONE',
    DONE: null,
    CANCELLED: null,
  } as const;
  const next = item.appointmentStatus === 'IN_PROGRESS' ? transitions[item.status] : null;
  return (
    <li className="py-2">
      <div className={row}>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold">{item.serviceName}</p>
            <Badge className={outlineBadge}>{itemStatusLabels[item.status]}</Badge>
          </div>
          <p className="break-words text-sm">
            {dateText(item.startAt)} · {localTime(item.startAt)} – {localTime(item.endAt)} ·{' '}
            {branchName(branches, item.branchId)}
          </p>
          <p className="text-sm text-muted-foreground">
            {item.appointmentCode} · {item.customerName} ·{' '}
            {appointmentStatusLabels[item.appointmentStatus]}
          </p>
        </div>
        {next && (
          <Button
            size="sm"
            disabled={mutation.pending}
            onClick={() =>
              void mutation.run(
                next,
                (key) => bookingAdminApi.setMyItemStatus(item.id, next, key),
                () => onUpdated(next),
              )
            }
          >
            {mutation.pending
              ? 'Đang cập nhật…'
              : next === 'IN_PROGRESS'
                ? 'Bắt đầu dịch vụ'
                : 'Hoàn tất dịch vụ'}
          </Button>
        )}
      </div>
      <ErrorNotice message={mutation.error} />
    </li>
  );
}
