import { useState, type FormEvent } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import {
  allPages,
  dispatchBranches,
  workforceApi,
  workforceDirectory,
  type Branch,
  type DateRange,
  type Shift,
  type ShiftInput,
  type Staff,
} from './api';
import { branchName, dateText, localTime, localClock, today, utcTime, weekOf } from './format';
import { useMutation, useResource } from './state';
import {
  BranchSelect,
  Empty,
  ErrorNotice,
  Field,
  Resource,
  Select,
  WeekPicker,
  formGrid,
  heading,
  outlineBadge,
  row,
  rowList,
} from './ui';

export function ShiftsPage({ tenantId, home }: { tenantId: string; home?: string }) {
  const [range, setRange] = useState(() => weekOf(today()));
  const [filter, setFilter] = useState('');
  const [chosenBranch, setChosenBranch] = useState('');
  const [editor, setEditor] = useState<'new' | Shift>();
  const [notice, setNotice] = useState('');
  const directory = useResource(tenantId, () =>
    home ? dispatchBranches(tenantId) : workforceDirectory.branches(),
  );
  const staff = useResource('staff', () =>
    allPages((pagination) => workforceApi.staff(pagination)),
  );
  const shifts = useResource(range.from, () =>
    allPages((pagination) => workforceApi.shifts({ ...range, ...pagination })),
  );
  const branches = directory.state.status === 'ready' ? directory.state.data : [];
  const activeBranches = branches.filter((branch) => branch.isActive);
  const people = staff.state.status === 'ready' ? staff.state.data : [];
  const publicationBranch = home || chosenBranch || activeBranches[0]?.id || '';
  const planning = useResource(`${publicationBranch}/${range.from}`, () =>
    publicationBranch
      ? allPages((pagination) =>
          workforceApi.planningDays(publicationBranch, { ...range, ...pagination }),
        )
      : Promise.resolve([]),
  );
  const days = planning.state.status === 'ready' ? planning.state.data : [];
  const publishedDates = new Set(days.map((day) => day.date));

  function changeWeek(date: string) {
    setRange(weekOf(date));
    setEditor(undefined);
    setNotice('');
  }

  function saved(message: string) {
    setEditor(undefined);
    setNotice(message);
    shifts.reload();
    planning.reload();
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className={heading}>Ca làm</h1>
        <Button
          disabled={!activeBranches.length || !people.some((person) => person.isActive)}
          onClick={() => {
            setEditor('new');
            setNotice('');
          }}
        >
          Xếp ca
        </Button>
      </header>
      <WeekPicker range={range} onChange={changeWeek} />
      {notice && (
        <p role="status" className="text-sm text-primary">
          {notice}
        </p>
      )}
      <Resource resource={directory} loading="Đang tải chi nhánh…">
        {() => null}
      </Resource>
      <Resource resource={staff} loading="Đang tải nhân sự…">
        {() => null}
      </Resource>
      {editor && (
        <ShiftEditor
          key={editor === 'new' ? editor : editor.id}
          shift={editor === 'new' ? undefined : editor}
          defaultDate={range.from}
          defaultBranch={filter || publicationBranch}
          branches={activeBranches}
          people={people.filter((person) => person.isActive)}
          onCancel={() => setEditor(undefined)}
          onSaved={() => saved('Đã lưu ca làm.')}
        />
      )}
      <Card>
        <CardHeader>
          <CardTitle>Lịch làm việc trong tuần</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="max-w-sm">
            <BranchSelect
              label="Lọc theo chi nhánh làm việc"
              branches={branches}
              value={filter}
              placeholder="Tất cả chi nhánh"
              onChange={setFilter}
            />
          </div>
          <Resource resource={shifts} loading="Đang tải ca làm…">
            {(allShifts) => {
              const visible = filter
                ? allShifts.filter((shift) => shift.branchId === filter)
                : allShifts;
              if (!visible.length) return <Empty>Chưa có ca làm trong tuần này.</Empty>;
              return (
                <ul className={rowList}>
                  {[...visible]
                    .sort((a, b) => a.startAt.localeCompare(b.startAt))
                    .map((shift) => {
                      const person = people.find((person) => person.id === shift.staffId);
                      const dispatch = person && person.branchId !== shift.branchId;
                      const isLocked =
                        shift.branchId === publicationBranch && publishedDates.has(shift.date);
                      return (
                        <li className={row} key={shift.id}>
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="break-words font-semibold">
                                {person?.fullName ?? shift.staffId}
                              </span>
                              {dispatch && <Badge>Điều động</Badge>}
                              {isLocked && <Badge className={outlineBadge}>Đã chốt lịch</Badge>}
                            </div>
                            <p className="text-sm">
                              {dateText(shift.date)} · {localTime(shift.startAt)} –{' '}
                              {localTime(shift.endAt)}
                            </p>
                            <p className="break-words text-sm text-muted-foreground">
                              {dispatch && (
                                <>Chi nhánh gốc {branchName(branches, person.branchId)} · </>
                              )}
                              Nơi làm việc {branchName(branches, shift.branchId)}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setEditor(shift);
                              setNotice('');
                            }}
                            disabled={isLocked || !person?.isActive || !activeBranches.length}
                          >
                            Sửa ca
                          </Button>
                        </li>
                      );
                    })}
                </ul>
              );
            }}
          </Resource>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Công bố lịch theo ngày</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-sm">
            <BranchSelect
              label="Chi nhánh công bố lịch"
              branches={activeBranches}
              value={publicationBranch}
              disabled={!!home}
              onChange={(value) => {
                setChosenBranch(value);
                setNotice('');
              }}
            />
          </div>
          {publicationBranch ? (
            <Resource resource={planning} loading="Đang tải ngày đã công bố…">
              {(published) => (
                <>
                  {published.length ? (
                    <ul className={rowList}>
                      {published.map((day) => (
                        <li className={row} key={day.date}>
                          <span>{dateText(day.date)}</span>
                          <Badge>Đã công bố</Badge>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Empty>Tuần này chưa có ngày nào được công bố.</Empty>
                  )}
                  <PublishForm
                    key={`${publicationBranch}/${range.from}`}
                    branch={publicationBranch}
                    range={range}
                    published={publishedDates}
                    onSaved={() => saved('Đã công bố lịch làm việc.')}
                  />
                </>
              )}
            </Resource>
          ) : (
            <Empty>Chọn chi nhánh để công bố lịch.</Empty>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function ShiftEditor({
  shift,
  defaultDate,
  defaultBranch,
  branches,
  people,
  onCancel,
  onSaved,
}: {
  shift?: Shift;
  defaultDate: string;
  defaultBranch: string;
  branches: Branch[];
  people: Staff[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [personId, setPersonId] = useState(shift?.staffId ?? '');
  const [branch, setBranch] = useState(
    shift?.branchId ?? (branches.some((item) => item.id === defaultBranch) ? defaultBranch : ''),
  );
  const [error, setError] = useState('');
  const mutation = useMutation();
  const person = people.find((item) => item.id === personId);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const date = String(form.get('date'));
    const start = String(form.get('start'));
    const end = String(form.get('end'));
    if (!person || !branches.some((item) => item.id === branch) || !date || !start || !end) {
      setError('Chọn KTV, chi nhánh và giờ kết thúc sau giờ bắt đầu trong cùng ngày.');
      return;
    }
    const startAt = utcTime(date, start);
    const endAt = utcTime(date, end);
    if (startAt >= endAt) {
      setError('Giờ kết thúc phải sau giờ bắt đầu trong cùng ngày.');
      return;
    }
    setError('');
    const input: ShiftInput = { staffId: personId, branchId: branch, date, startAt, endAt };
    void mutation.run(input, (key) => workforceApi.saveShift(input, key, shift?.id), onSaved);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{shift ? 'Sửa ca làm' : 'Xếp ca làm'}</CardTitle>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={submit}>
          <fieldset disabled={mutation.pending} className={formGrid}>
            <Field label="Kỹ thuật viên">
              {(id) => (
                <Select
                  id={id}
                  value={personId}
                  required
                  onChange={(event) => setPersonId(event.target.value)}
                >
                  <option value="">Chọn kỹ thuật viên</option>
                  {people.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.fullName} · {branchName(branches, item.branchId)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <BranchSelect
              label="Chi nhánh làm việc"
              branches={branches}
              value={branch}
              onChange={setBranch}
            />
            {person && branch && person.branchId !== branch && (
              <p className="md:col-span-2 text-sm">
                Điều động từ {branchName(branches, person.branchId)} đến{' '}
                {branchName(branches, branch)}.
              </p>
            )}
            <Field label="Ngày làm việc">
              {(id) => (
                <Input
                  id={id}
                  name="date"
                  type="date"
                  defaultValue={shift?.date ?? defaultDate}
                  required
                />
              )}
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Bắt đầu (giờ VN)">
                {(id) => (
                  <Input
                    id={id}
                    name="start"
                    type="time"
                    step="0.001"
                    defaultValue={shift ? localClock(shift.startAt) : undefined}
                    required
                  />
                )}
              </Field>
              <Field label="Kết thúc (giờ VN)">
                {(id) => (
                  <Input
                    id={id}
                    name="end"
                    type="time"
                    step="0.001"
                    defaultValue={shift ? localClock(shift.endAt) : undefined}
                    required
                  />
                )}
              </Field>
            </div>
          </fieldset>
          <ErrorNotice message={error || mutation.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={mutation.pending}>
              {mutation.pending ? 'Đang lưu…' : 'Lưu ca'}
            </Button>
            <Button variant="outline" disabled={mutation.pending} onClick={onCancel}>
              Hủy
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function PublishForm({
  branch,
  range,
  published,
  onSaved,
}: {
  branch: string;
  range: DateRange;
  published: ReadonlySet<string>;
  onSaved: () => void;
}) {
  const [day, setDay] = useState(range.from);
  const [confirm, setConfirm] = useState(false);
  const mutation = useMutation();
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (confirm && day && !published.has(day)) {
          void mutation.run(day, (key) => workforceApi.publish(branch, day, key), onSaved);
        }
      }}
    >
      <fieldset className="space-y-3" disabled={mutation.pending}>
        <div className="max-w-xs">
          <Field label="Ngày công bố">
            {(id) => (
              <Input
                id={id}
                type="date"
                min={range.from}
                max={range.to}
                value={day}
                required
                onChange={(event) => {
                  setDay(event.target.value);
                  setConfirm(false);
                }}
              />
            )}
          </Field>
        </div>
        {published.has(day) ? (
          <p className="text-sm">Ngày này đã được công bố.</p>
        ) : (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={confirm}
              onChange={(event) => setConfirm(event.target.checked)}
            />
            Xác nhận chốt lịch. Các ca thuộc lịch đã công bố sẽ bị khóa.
          </label>
        )}
      </fieldset>
      <ErrorNotice message={mutation.error} />
      <Button type="submit" disabled={mutation.pending || !confirm || published.has(day)}>
        {mutation.pending ? 'Đang công bố…' : 'Công bố lịch'}
      </Button>
    </form>
  );
}
