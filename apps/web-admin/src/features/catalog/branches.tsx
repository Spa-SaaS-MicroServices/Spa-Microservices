import { useState, type FormEvent } from 'react';
import { CalendarX, Eye, EyeOff, Pencil, Plus, Trash2, X } from 'lucide-react';
import { FormField } from '../../components/form-field';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { useAuth } from '../../lib/auth';
import { catalogApi, type Branch, type BranchInput, type OpeningWindow } from './api';
import {
  EmptyState,
  ErrorAlert,
  ListError,
  ListLoading,
  PageHeader,
  Pager,
  WEEKDAYS,
  WeeklyHours,
  formatDate,
  tableHeadClass,
  useIdempotencyKey,
  useLoad,
  useSubmit,
} from './shared';

interface Day {
  open: boolean;
  from: string;
  to: string;
}
interface Draft {
  name: string;
  address: string;
  lat: string;
  lng: string;
  days: Day[];
  holidays: string[];
}
const emptyDraft = (): Draft => ({
  name: '',
  address: '',
  lat: '',
  lng: '',
  days: WEEKDAYS.map(() => ({ open: true, from: '09:00', to: '18:00' })),
  holidays: [],
});
function toDraft(branch: Branch): Draft {
  return {
    name: branch.name,
    address: branch.address,
    lat: branch.lat === null ? '' : String(branch.lat),
    lng: branch.lng === null ? '' : String(branch.lng),
    days: WEEKDAYS.map((_, day) => {
      const window = branch.openingHours.find((w) => w.dayOfWeek === day);
      return window
        ? { open: true, from: window.open, to: window.close }
        : { open: false, from: '09:00', to: '18:00' };
    }),
    holidays: [...branch.holidays].sort(),
  };
}

/** Client checks mirror BR04 for fast feedback; the server re-validates everything. */
export function validateBranch(draft: Draft): {
  input?: BranchInput;
  errors: Record<string, string>;
} {
  const errors: Record<string, string> = {};
  const name = draft.name.trim();
  const address = draft.address.trim();
  if (!name || name.length > 120) errors.name = 'Tên chi nhánh cần 1–120 ký tự.';
  if (!address || address.length > 255) errors.address = 'Địa chỉ cần 1–255 ký tự.';
  const coordinate = (raw: string, limit: number, field: 'lat' | 'lng') => {
    if (!raw.trim()) return undefined;
    const value = Number(raw);
    if (!Number.isFinite(value) || Math.abs(value) > limit)
      errors[field] = `Giá trị từ -${limit} đến ${limit}.`;
    return value;
  };
  const lat = coordinate(draft.lat, 90, 'lat');
  const lng = coordinate(draft.lng, 180, 'lng');
  if ((lat === undefined) !== (lng === undefined) && !errors.lat && !errors.lng)
    errors.lat = 'Nhập đủ cả vĩ độ và kinh độ, hoặc để trống cả hai.';
  const openingHours: OpeningWindow[] = [];
  draft.days.forEach((day, dayOfWeek) => {
    if (!day.open) return;
    if (!day.from || !day.to || day.from >= day.to)
      errors[`day-${dayOfWeek}`] = 'Giờ mở cửa phải trước giờ đóng cửa.';
    openingHours.push({ dayOfWeek, open: day.from, close: day.to });
  });
  if (Object.keys(errors).length) return { errors };
  const input: BranchInput = { name, address, openingHours, holidays: draft.holidays };
  if (lat !== undefined && lng !== undefined) Object.assign(input, { lat, lng });
  return { input, errors };
}

function BranchForm({
  branch,
  onDone,
  onCancel,
  onConflict,
}: {
  branch: Branch | null;
  onDone: () => void;
  onCancel: () => void;
  onConflict: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => (branch ? toDraft(branch) : emptyDraft()));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [holiday, setHoliday] = useState('');
  const submit = useSubmit(onConflict);
  const key = useIdempotencyKey({ id: branch?.id, draft });
  const setDay = (index: number, patch: Partial<Day>) =>
    setDraft({ ...draft, days: draft.days.map((d, i) => (i === index ? { ...d, ...patch } : d)) });

  async function save(event: FormEvent) {
    event.preventDefault();
    const result = validateBranch(draft);
    setErrors(result.errors);
    if (!result.input) return;
    const saved = await submit.run(() =>
      branch
        ? catalogApi.updateBranch(branch.id, result.input!, key)
        : catalogApi.createBranch(result.input!, key),
    );
    if (saved) onDone();
  }
  function addHoliday() {
    if (!holiday || draft.holidays.includes(holiday)) return;
    setDraft({ ...draft, holidays: [...draft.holidays, holiday].sort() });
    setHoliday('');
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-lg">
          {branch ? `Sửa ${branch.name}` : 'Thêm chi nhánh'}
        </CardTitle>
        <Button variant="ghost" size="icon" aria-label="Đóng biểu mẫu" onClick={onCancel}>
          <X />
        </Button>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} noValidate className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="branch-name" label="Tên chi nhánh" required error={errors.name}>
              <Input
                id="branch-name"
                value={draft.name}
                maxLength={120}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </FormField>
            <FormField id="branch-address" label="Địa chỉ" required error={errors.address}>
              <Input
                id="branch-address"
                value={draft.address}
                maxLength={255}
                onChange={(e) => setDraft({ ...draft, address: e.target.value })}
              />
            </FormField>
            <FormField id="branch-lat" label="Vĩ độ" hint="Không bắt buộc" error={errors.lat}>
              <Input
                id="branch-lat"
                inputMode="decimal"
                value={draft.lat}
                onChange={(e) => setDraft({ ...draft, lat: e.target.value })}
              />
            </FormField>
            <FormField id="branch-lng" label="Kinh độ" hint="Không bắt buộc" error={errors.lng}>
              <Input
                id="branch-lng"
                inputMode="decimal"
                value={draft.lng}
                onChange={(e) => setDraft({ ...draft, lng: e.target.value })}
              />
            </FormField>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">Giờ mở cửa theo thứ (giờ Việt Nam)</legend>
            {draft.days.map((day, index) => (
              <div key={WEEKDAYS[index]} className="flex flex-wrap items-center gap-3 text-sm">
                <label className="flex w-32 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={day.open}
                    onChange={(e) => setDay(index, { open: e.target.checked })}
                  />
                  {WEEKDAYS[index]}
                </label>
                {day.open ? (
                  <>
                    <Input
                      aria-label={`Giờ mở ${WEEKDAYS[index]}`}
                      type="time"
                      className="w-32"
                      value={day.from}
                      onChange={(e) => setDay(index, { from: e.target.value })}
                    />
                    <span>–</span>
                    <Input
                      aria-label={`Giờ đóng ${WEEKDAYS[index]}`}
                      type="time"
                      className="w-32"
                      value={day.to}
                      onChange={(e) => setDay(index, { to: e.target.value })}
                    />
                  </>
                ) : (
                  <span className="text-muted-foreground">Nghỉ</span>
                )}
                {errors[`day-${index}`] && (
                  <span role="alert" className="text-xs text-destructive">
                    {errors[`day-${index}`]}
                  </span>
                )}
              </div>
            ))}
          </fieldset>
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">Ngày nghỉ lễ</legend>
            <div className="flex flex-wrap gap-2">
              <Input
                aria-label="Ngày nghỉ"
                type="date"
                className="w-48"
                value={holiday}
                onChange={(e) => setHoliday(e.target.value)}
              />
              <Button type="button" variant="outline" onClick={addHoliday} disabled={!holiday}>
                <Plus /> Thêm ngày
              </Button>
            </div>
            {draft.holidays.length === 0 ? (
              <p className="text-sm text-muted-foreground">Chưa có ngày nghỉ.</p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {draft.holidays.map((date) => (
                  <li key={date}>
                    <Badge>
                      {formatDate(date)}
                      <button
                        type="button"
                        aria-label={`Bỏ ngày nghỉ ${formatDate(date)}`}
                        onClick={() =>
                          setDraft({ ...draft, holidays: draft.holidays.filter((d) => d !== date) })
                        }
                      >
                        <Trash2 size={12} />
                      </button>
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">
              Sửa giờ/ngày nghỉ chỉ áp dụng cho các ngày chưa công bố.
            </p>
          </fieldset>
          {submit.error && <ErrorAlert error={submit.error} />}
          <div className="flex gap-2">
            <Button type="submit" disabled={submit.busy}>
              {submit.busy ? 'Đang lưu…' : 'Lưu chi nhánh'}
            </Button>
            <Button type="button" variant="outline" onClick={onCancel}>
              Hủy
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function BranchActions({
  branch,
  canToggle,
  onEdit,
  onDone,
}: {
  branch: Branch;
  canToggle: boolean;
  onEdit: () => void;
  onDone: () => void;
}) {
  const submit = useSubmit();
  const key = useIdempotencyKey({ id: branch.id, isActive: !branch.isActive });
  return (
    <>
      <div className="flex justify-end gap-2 whitespace-nowrap">
        <Button variant="outline" size="sm" onClick={onEdit}>
          <Pencil /> Sửa
        </Button>
        {canToggle && (
          <Button
            className="min-w-24"
            variant="outline"
            size="sm"
            disabled={submit.busy}
            onClick={async () =>
              (await submit.run(() =>
                catalogApi.setBranchActive(branch.id, !branch.isActive, key),
              )) && onDone()
            }
          >
            {branch.isActive ? <EyeOff /> : <Eye />} {branch.isActive ? 'Ẩn' : 'Hiện lại'}
          </Button>
        )}
      </div>
      {submit.error && (
        <div className="mt-2 ml-auto max-w-48 text-left">
          <ErrorAlert error={submit.error} />
        </div>
      )}
    </>
  );
}

/** `/catalog/branches`: TO quản lý mọi chi nhánh; BM chỉ xem/sửa chi nhánh của mình. */
export function BranchesPage() {
  const { user } = useAuth();
  const isOwner = user?.role === 'TENANT_OWNER';
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Branch | 'new' | null>(null);
  const { state, reload } = useLoad(() => catalogApi.listBranches({ page }), `branches/${page}`);
  const done = () => {
    setEditing(null);
    reload();
  };

  let body;
  if (state.status === 'loading') body = <ListLoading label="Đang tải chi nhánh…" />;
  else if (state.status === 'error') body = <ListError error={state.error} onRetry={reload} />;
  else if (state.data.items.length === 0) body = <EmptyState>Chưa có chi nhánh nào.</EmptyState>;
  else
    body = (
      <>
        <div
          role="region"
          aria-label="Danh sách chi nhánh"
          tabIndex={0}
          className="overflow-x-auto"
        >
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className={tableHeadClass}>
                <th scope="col" className="rounded-l-lg px-3 py-3">
                  Chi nhánh
                </th>
                <th scope="col" className="px-3 py-3">
                  Giờ mở cửa
                </th>
                <th scope="col" className="px-3 py-3 whitespace-nowrap">
                  Ngày nghỉ
                </th>
                <th scope="col" className="px-3 py-3">
                  Trạng thái
                </th>
                <th scope="col" className="rounded-r-lg px-3 py-3 text-right">
                  Thao tác
                </th>
              </tr>
            </thead>
            <tbody>
              {state.data.items.map((branch) => (
                <tr key={branch.id} className="border-b border-border/60 last:border-0">
                  <td className="min-w-36 px-3 py-3">
                    <span className="font-semibold">{branch.name}</span>
                    <span className="block text-xs text-muted-foreground">{branch.address}</span>
                  </td>
                  <td className="min-w-44 px-3 py-3">
                    <WeeklyHours hours={branch.openingHours} />
                  </td>
                  <td className="px-3 py-3 text-xs whitespace-nowrap">
                    <CalendarX size={12} className="mr-1 inline" />
                    {branch.holidays.length} ngày
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    <Badge>{branch.isActive ? 'Đang hoạt động' : 'Đã ẩn'}</Badge>
                  </td>
                  <td className="px-3 py-3">
                    {(isOwner || branch.id === user?.branchId) && (
                      <BranchActions
                        branch={branch}
                        canToggle={isOwner}
                        onEdit={() => setEditing(branch)}
                        onDone={reload}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager
          page={state.data.page}
          pageSize={state.data.pageSize}
          total={state.data.total}
          onPage={setPage}
        />
      </>
    );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Chi nhánh"
        description={
          isOwner
            ? 'Tên, địa chỉ, giờ mở cửa và ngày nghỉ của từng chi nhánh.'
            : 'Cấu hình giờ mở cửa và ngày nghỉ của chi nhánh bạn quản lý.'
        }
        actions={
          isOwner && (
            <Button onClick={() => setEditing('new')}>
              <Plus /> Thêm chi nhánh
            </Button>
          )
        }
      />
      {editing && (
        <BranchForm
          key={editing === 'new' ? 'new' : editing.id}
          branch={editing === 'new' ? null : editing}
          onDone={done}
          onConflict={reload}
          onCancel={() => setEditing(null)}
        />
      )}
      <Card>
        <CardContent className="pt-6">{body}</CardContent>
      </Card>
    </div>
  );
}
