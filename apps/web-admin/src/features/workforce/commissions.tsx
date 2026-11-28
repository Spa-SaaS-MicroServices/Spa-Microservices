import { useState, type FormEvent, type ReactNode } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import {
  allPages,
  workforceApi,
  workforceDirectory,
  type BranchName,
  type Commission,
} from './api';
import { branchName, commissionKind, rate, today, vnd } from './format';
import { useMutation, useResource } from './state';
import {
  BranchSelect,
  Empty,
  ErrorNotice,
  Field,
  Pager,
  Resource,
  heading,
  outlineBadge,
  row,
  rowList,
} from './ui';

function Period({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Kỳ hoa hồng (tháng Việt Nam)">
      {(id) => (
        <Input
          id={id}
          type="month"
          value={value}
          onChange={(event) => {
            if (/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value)) onChange(event.target.value);
          }}
        />
      )}
    </Field>
  );
}

export function CommissionsPage({ home }: { home?: string }) {
  const [branch, setBranch] = useState(home ?? '');
  const [period, setPeriod] = useState(() => today().slice(0, 7));
  const [notice, setNotice] = useState('');
  const directory = useResource('branches', workforceDirectory.branches);
  const branches = directory.state.status === 'ready' ? directory.state.data : [];
  const scopedBranch = branch || branches[0]?.id || '';

  return (
    <div className="space-y-5">
      <h1 className={heading}>Hoa hồng</h1>
      <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
        <BranchSelect
          branches={branches}
          value={scopedBranch}
          disabled={!!home}
          onChange={(value) => {
            setBranch(value);
            setNotice('');
          }}
        />
        <Period
          value={period}
          onChange={(value) => {
            setPeriod(value);
            setNotice('');
          }}
        />
      </div>
      <Resource resource={directory} loading="Đang tải chi nhánh…">
        {() => null}
      </Resource>
      {notice && (
        <p role="status" className="text-sm text-primary">
          {notice}
        </p>
      )}
      {scopedBranch ? (
        <BranchLedger
          key={`${scopedBranch}/${period}`}
          branch={scopedBranch}
          period={period}
          onSaved={setNotice}
        />
      ) : (
        <Empty>Chọn chi nhánh để xem sổ hoa hồng.</Empty>
      )}
    </div>
  );
}

function BranchLedger({
  branch,
  period,
  onSaved,
}: {
  branch: string;
  period: string;
  onSaved: (message: string) => void;
}) {
  const [page, setPage] = useState(1);
  const [correction, setCorrection] = useState<Commission>();
  const list = useResource(String(page), () =>
    workforceApi.commissions(branch, { payPeriod: period, page }),
  );
  const staff = useResource('staff', () =>
    allPages((pagination) => workforceApi.staff(pagination)),
  );
  const names = new Map(
    staff.state.status === 'ready'
      ? staff.state.data.map((person) => [person.id, person.fullName])
      : [],
  );

  return (
    <>
      {correction && (
        <CorrectionForm
          key={correction.id}
          record={correction}
          onCancel={() => setCorrection(undefined)}
          onSaved={(message) => {
            setCorrection(undefined);
            onSaved(message);
            setPage(1);
            list.reload();
          }}
        />
      )}
      <Card>
        <CardHeader>
          <CardTitle>Sổ hoa hồng chi nhánh</CardTitle>
        </CardHeader>
        <CardContent>
          <Resource resource={list} loading="Đang tải sổ hoa hồng…">
            {(data) => {
              const reversed = new Set(data.items.map((item) => item.reversesRecordId));
              return (
                <>
                  {!data.items.length && <Empty>Kỳ này chưa có bản ghi hoa hồng.</Empty>}
                  <ul className={rowList}>
                    {data.items.map((record) => (
                      <LedgerRow
                        key={record.id}
                        record={record}
                        context={names.get(record.staffId) ?? record.staffId}
                      >
                        {!record.isAdjustment && record.amount > 0 && (
                          <Button size="sm" variant="outline" onClick={() => setCorrection(record)}>
                            Điều chỉnh giảm
                          </Button>
                        )}
                        {record.isAdjustment &&
                          record.amount < 0 &&
                          !record.reversesRecordId &&
                          (reversed.has(record.id) ? (
                            <Badge className={outlineBadge}>Đã hoàn điều chỉnh</Badge>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setCorrection(record)}
                            >
                              Hoàn điều chỉnh
                            </Button>
                          ))}
                      </LedgerRow>
                    ))}
                  </ul>
                  <Pager
                    data={data}
                    onPage={(value) => {
                      setPage(value);
                      setCorrection(undefined);
                    }}
                  />
                </>
              );
            }}
          </Resource>
        </CardContent>
      </Card>
    </>
  );
}

function LedgerRow({
  record,
  context,
  children,
}: {
  record: Commission;
  context: string;
  children?: ReactNode;
}) {
  return (
    <li className={row}>
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-words font-semibold">{context}</span>
          <Badge className={record.isAdjustment ? outlineBadge : undefined}>
            {commissionKind(record)}
          </Badge>
        </div>
        {!record.isAdjustment && (
          <p className="text-sm text-muted-foreground">
            {vnd(record.baseAmount)} × {rate(record.appliedRate)} · Tỷ lệ{' '}
            {record.rateSource === 'STAFF' ? 'nhân viên' : 'dịch vụ'}
          </p>
        )}
        {record.note && <p className="break-words text-sm text-muted-foreground">{record.note}</p>}
        <p className="break-all text-xs text-muted-foreground">
          Mã dịch vụ đã thực hiện {record.appointmentItemId}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-semibold tabular-nums">{vnd(record.amount)}</span>
        {children}
      </div>
    </li>
  );
}

function CorrectionForm({
  record,
  onCancel,
  onSaved,
}: {
  record: Commission;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const mutation = useMutation();
  const [error, setError] = useState('');
  const reversing = record.isAdjustment;
  const title = reversing ? 'Hoàn điều chỉnh' : 'Điều chỉnh giảm';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const reason = String(form.get('reason') ?? '').trim();
    const reduceBy = Number(form.get('reduceBy'));
    if (
      !reason ||
      (!reversing && (!Number.isSafeInteger(reduceBy) || reduceBy < 1 || reduceBy > record.amount))
    ) {
      setError(reversing ? 'Nhập lý do hoàn điều chỉnh.' : 'Nhập lý do và số tiền giảm hợp lệ.');
      return;
    }
    setError('');
    const input = reversing ? { reason } : { reduceBy, reason };
    void mutation.run(
      input,
      (key) =>
        reversing
          ? workforceApi.reverse(record, { reason }, key)
          : workforceApi.adjust(record, { reduceBy, reason }, key),
      () => onSaved(reversing ? 'Đã ghi dòng hoàn điều chỉnh.' : 'Đã ghi dòng điều chỉnh giảm.'),
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <form className="space-y-3" onSubmit={submit}>
          <fieldset className="space-y-3" disabled={mutation.pending}>
            {reversing ? (
              <p className="text-sm">Số tiền sẽ hoàn {vnd(-record.amount)}</p>
            ) : (
              <Field label="Số tiền giảm (₫)" hint={`Hoa hồng gốc ${vnd(record.amount)}`}>
                {(id, hint) => (
                  <Input
                    id={id}
                    aria-describedby={hint}
                    type="number"
                    name="reduceBy"
                    min="1"
                    max={record.amount}
                    step="1"
                    required
                  />
                )}
              </Field>
            )}
            <Field label="Lý do">
              {(id) => <Textarea id={id} name="reason" maxLength={500} required />}
            </Field>
          </fieldset>
          <ErrorNotice message={error || mutation.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={mutation.pending}>
              {mutation.pending ? 'Đang lưu…' : 'Xác nhận'}
            </Button>
            <Button variant="outline" onClick={onCancel} disabled={mutation.pending}>
              Hủy
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export function MyCommissions({ tenantId }: { tenantId: string }) {
  const [period, setPeriod] = useState(() => today().slice(0, 7));
  const [page, setPage] = useState(1);
  const list = useResource(period, () =>
    allPages((pagination) => workforceApi.myCommissions({ payPeriod: period, ...pagination })),
  );
  const directory = useResource(tenantId, () => workforceDirectory.publicBranches(tenantId));
  const branches: BranchName[] = directory.state.status === 'ready' ? directory.state.data : [];

  return (
    <div className="space-y-5">
      <h1 className={heading}>Hoa hồng của tôi</h1>
      <div className="max-w-sm">
        <Period
          value={period}
          onChange={(value) => {
            setPeriod(value);
            setPage(1);
          }}
        />
      </div>
      <Resource resource={list} loading="Đang tải hoa hồng của bạn…">
        {(records) => {
          if (!records.length) return <Empty>Bạn chưa có bản ghi hoa hồng trong kỳ này.</Empty>;
          const adjustments = records
            .filter((record) => record.isAdjustment)
            .reduce((sum, record) => sum + record.amount, 0);
          const net = records.reduce((sum, record) => sum + record.amount, 0);
          const pageSize = 20;
          const items = records.slice((page - 1) * pageSize, page * pageSize);
          return (
            <>
              <dl className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-border bg-card p-4">
                  <dt className="text-sm text-muted-foreground">Hoa hồng thực nhận</dt>
                  <dd className="font-heading text-xl font-semibold tabular-nums">{vnd(net)}</dd>
                </div>
                <div className="rounded-xl border border-border bg-card p-4">
                  <dt className="text-sm text-muted-foreground">Điều chỉnh ròng</dt>
                  <dd className="font-heading text-xl font-semibold tabular-nums">
                    {vnd(adjustments)}
                  </dd>
                </div>
              </dl>
              <Card>
                <CardHeader>
                  <CardTitle>Chi tiết hoa hồng</CardTitle>
                </CardHeader>
                <CardContent>
                  <ul className={rowList}>
                    {items.map((record) => (
                      <LedgerRow
                        key={record.id}
                        record={record}
                        context={branchName(branches, record.branchId)}
                      />
                    ))}
                  </ul>
                  <Pager data={{ items, page, pageSize, total: records.length }} onPage={setPage} />
                </CardContent>
              </Card>
            </>
          );
        }}
      </Resource>
    </div>
  );
}
