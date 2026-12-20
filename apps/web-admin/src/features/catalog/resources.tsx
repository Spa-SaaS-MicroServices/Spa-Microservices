import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Eye, EyeOff, Pencil, Plus, Wrench, X } from 'lucide-react';
import { FormField } from '../../components/form-field';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { useAuth } from '../../lib/auth';
import { catalogApi, type Branch, type Named, type Resource } from './api';
import {
  EmptyState,
  ErrorAlert,
  ListError,
  ListLoading,
  PageHeader,
  Pager,
  ToggleButton,
  resourceStatusLabels,
  selectClass,
  tableHeadClass,
  useIdempotencyKey,
  useLoad,
  useSubmit,
} from './shared';

/** FR-RES-06: loại tài nguyên dùng chung mọi chi nhánh, TO quản lý. */
function ResourceTypes({ canEdit, onChange }: { canEdit: boolean; onChange: () => void }) {
  const { state, reload } = useLoad(
    () => catalogApi.listResourceTypes({ pageSize: 100 }),
    'resource-types',
  );
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const submit = useSubmit(() => reload());
  const key = useIdempotencyKey({ name: name.trim() });
  const renameKey = useIdempotencyKey(renaming);
  const changed = () => {
    reload();
    onChange();
  };
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    if (await submit.run(() => catalogApi.createResourceType(name.trim(), key))) {
      setName('');
      changed();
    }
  }
  async function rename(event: FormEvent) {
    event.preventDefault();
    if (!renaming?.name.trim()) return;
    if (
      await submit.run(() =>
        catalogApi.updateResourceType(renaming.id, renaming.name.trim(), renameKey),
      )
    ) {
      setRenaming(null);
      changed();
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Loại tài nguyên</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {state.status === 'loading' && <ListLoading label="Đang tải loại tài nguyên…" />}
        {state.status === 'error' && <ListError error={state.error} onRetry={reload} />}
        {state.status === 'ready' &&
          (state.data.items.length === 0 ? (
            <EmptyState>Chưa có loại tài nguyên (ví dụ: Phòng massage, Máy RF).</EmptyState>
          ) : (
            <ul className="divide-y divide-border/60 text-sm">
              {state.data.items.map((type) => (
                <li key={type.id} className="flex items-center justify-between gap-2 py-2">
                  {renaming?.id === type.id ? (
                    <form onSubmit={rename} className="flex flex-1 gap-2">
                      <Input
                        aria-label="Tên loại tài nguyên"
                        maxLength={120}
                        value={renaming.name}
                        onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                      />
                      <Button type="submit" size="sm" disabled={submit.busy}>
                        Lưu
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setRenaming(null)}
                      >
                        Hủy
                      </Button>
                    </form>
                  ) : (
                    <>
                      <span>
                        {type.name} {!type.isActive && <Badge>Đã ẩn</Badge>}
                      </span>
                      {canEdit && (
                        <span className="space-x-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setRenaming({ id: type.id, name: type.name })}
                          >
                            <Pencil /> Đổi tên
                          </Button>
                          <ToggleButton
                            id={type.id}
                            target={!type.isActive}
                            label={type.isActive ? 'Ẩn' : 'Hiện lại'}
                            icon={type.isActive ? <EyeOff /> : <Eye />}
                            action={(key) =>
                              catalogApi.setResourceTypeActive(type.id, !type.isActive, key)
                            }
                            onDone={changed}
                          />
                        </span>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          ))}
        {canEdit && (
          <form onSubmit={add} className="flex gap-2">
            <Input
              aria-label="Tên loại tài nguyên mới"
              placeholder="Tên loại tài nguyên mới"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" variant="outline" disabled={submit.busy || !name.trim()}>
              <Plus /> Thêm loại
            </Button>
          </form>
        )}
        {submit.error && <ErrorAlert error={submit.error} />}
      </CardContent>
    </Card>
  );
}

export const MAX_BULK_RESOURCES = 50;

/**
 * Tên cho thêm hàng loạt: "Giường" ×3 từ số 4 → Giường 4, Giường 5, Giường 6. Số lượng 1 giữ
 * nguyên tên đã nhập. Mỗi tài nguyên vẫn là một bản ghi riêng (occupancy theo từng resource).
 */
export function bulkResourceNames(prefix: string, count: number, start = 1): string[] {
  const name = prefix.trim();
  if (count <= 1) return [name];
  return Array.from({ length: count }, (_, i) => `${name} ${start + i}`);
}

const normalized = (name: string) => name.trim().toLowerCase();
/**
 * Tên đã có trong chi nhánh (không phân biệt hoa thường, kể cả tài nguyên đã ẩn) — cùng quy tắc
 * với unique index của server. Bỏ qua chính tài nguyên đang sửa.
 */
export function duplicateNames(
  names: string[],
  existing: Pick<Resource, 'id' | 'name'>[],
  selfId?: string,
): string[] {
  const taken = new Set(existing.filter((r) => r.id !== selfId).map((r) => normalized(r.name)));
  return names.filter((name) => taken.has(normalized(name)));
}

/** Một Idempotency-Key cho mỗi tài nguyên, ổn định khi payload không đổi để bấm lưu lại an toàn. */
function useIdempotencyKeys(count: number, payload: unknown) {
  const signature = JSON.stringify({ count, payload });
  return useMemo(() => Array.from({ length: count }, () => crypto.randomUUID()), [signature]);
}

function ResourceForm({
  resource,
  branches,
  types,
  fixedBranch,
  onDone,
  onCancel,
  onConflict,
}: {
  resource: Resource | null;
  branches: Branch[];
  types: Named[];
  fixedBranch: string | null;
  onDone: () => void;
  onCancel: () => void;
  onConflict: () => void;
}) {
  const firstType = types.find((t) => t.isActive);
  const [draft, setDraft] = useState({
    // Tài nguyên mới: gợi ý tên theo loại để giảm nhập sai (ví dụ loại phòng mà đặt tên ghế).
    name: resource?.name ?? firstType?.name ?? '',
    branchId: resource?.branchId ?? fixedBranch ?? branches.find((b) => b.isActive)?.id ?? '',
    typeId: resource?.typeId ?? firstType?.id ?? '',
  });
  // Tên còn đang là gợi ý tự động: đổi loại thì đổi theo; người dùng gõ tên thì thôi.
  const [autoName, setAutoName] = useState(!resource);
  const [bulk, setBulk] = useState({ count: '1', start: '1' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [created, setCreated] = useState(0);
  const submit = useSubmit(onConflict);
  const key = useIdempotencyKey({ id: resource?.id, draft });
  const count = resource ? 1 : Number(bulk.count);
  const start = Number(bulk.start);
  const bulkValid =
    Number.isInteger(count) &&
    count >= 1 &&
    count <= MAX_BULK_RESOURCES &&
    Number.isInteger(start) &&
    start >= 1;
  const names = bulkValid ? bulkResourceNames(draft.name, count, start) : [];
  const isBulk = bulkValid && count > 1;
  const keys = useIdempotencyKeys(bulkValid ? count : 0, { draft, start });
  // Tài nguyên đã tạo bằng bộ key hiện tại (thử lại sẽ được server phát lại, không phải trùng).
  // Đổi form → bộ key mới → danh sách này không còn đúng nên làm rỗng.
  const createdIds = useRef<string[]>([]);
  useEffect(() => {
    createdIds.current = [];
  }, [keys]);
  async function save(event: FormEvent) {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (!bulkValid) {
      if (!Number.isInteger(count) || count < 1 || count > MAX_BULK_RESOURCES)
        found.count = `Số lượng từ 1 đến ${MAX_BULK_RESOURCES}.`;
      if (!Number.isInteger(start) || start < 1) found.start = 'Số bắt đầu là số nguyên ≥ 1.';
    }
    const longest = names.reduce((max, n) => Math.max(max, n.length), 0);
    if (!draft.name.trim() || longest > 120) found.name = 'Tên tài nguyên cần 1–120 ký tự.';
    if (!draft.branchId) found.branchId = 'Chọn chi nhánh.';
    if (!draft.typeId) found.typeId = 'Chọn loại tài nguyên.';
    const branch = branches.find((b) => b.id === draft.branchId);
    if (branch && !branch.isActive && branch.id !== resource?.branchId)
      found.branchId = 'Chi nhánh đã ẩn, không thể thêm tài nguyên vào.';
    const type = types.find((t) => t.id === draft.typeId);
    if (type && !type.isActive && type.id !== resource?.typeId)
      found.typeId = 'Loại tài nguyên đã ẩn.';
    setErrors(found);
    if (Object.keys(found).length) return;
    if (resource) {
      const input = { ...draft, name: names[0] };
      if (await submit.run(() => catalogApi.updateResource(resource.id, input, key))) onDone();
      return;
    }
    setCreated(0);
    const done = await submit.run(async () => {
      // Kiểm trước để báo đủ các tên trùng một lần, không tạo dở dang. Server vẫn là lớp chặn
      // cuối (unique index) nếu có người khác tạo cùng lúc. Bỏ qua tên do chính lần bấm trước
      // tạo ra (đang thử lại sau lỗi): server trả lại kết quả cũ theo Idempotency-Key.
      const existing = await catalogApi.listAllResources(draft.branchId);
      const clash = duplicateNames(
        names,
        existing.filter((r) => !createdIds.current.includes(r.id)),
      );
      if (clash.length) {
        setErrors({
          name: `Đã có ở chi nhánh này: ${clash.slice(0, 5).join(', ')}${
            clash.length > 5 ? ` và ${clash.length - 5} tên khác` : ''
          }. Đổi tên hoặc số bắt đầu.`,
        });
        return false;
      }
      // Tuần tự, mỗi tài nguyên một key: lỗi giữa chừng thì bấm lưu lại, các cái đã tạo được
      // server trả lại kết quả cũ theo Idempotency-Key nên không bị tạo trùng.
      for (let i = 0; i < names.length; i++) {
        const saved = await catalogApi.createResource({ ...draft, name: names[i] }, keys[i]);
        if (!createdIds.current.includes(saved.id)) createdIds.current.push(saved.id);
        setCreated(i + 1);
      }
      return true;
    });
    if (done) onDone();
  }
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-lg">
          {resource ? `Sửa ${resource.name}` : 'Thêm tài nguyên'}
        </CardTitle>
        <Button variant="ghost" size="icon" aria-label="Đóng biểu mẫu" onClick={onCancel}>
          <X />
        </Button>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} noValidate className="grid gap-4 sm:grid-cols-3">
          <FormField
            id="res-name"
            label={isBulk ? 'Tiền tố tên' : 'Tên tài nguyên'}
            required
            error={errors.name}
          >
            <Input
              id="res-name"
              maxLength={120}
              value={draft.name}
              onChange={(e) => {
                setAutoName(false);
                setDraft({ ...draft, name: e.target.value });
              }}
            />
          </FormField>
          <FormField id="res-branch" label="Chi nhánh" required error={errors.branchId}>
            <select
              id="res-branch"
              className={selectClass}
              value={draft.branchId}
              disabled={!!fixedBranch}
              onChange={(e) => setDraft({ ...draft, branchId: e.target.value })}
            >
              {branches.map((b) => (
                <option
                  key={b.id}
                  value={b.id}
                  disabled={!b.isActive && b.id !== resource?.branchId}
                >
                  {b.name}
                  {b.isActive ? '' : ' (đã ẩn)'}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="res-type" label="Loại tài nguyên" required error={errors.typeId}>
            <select
              id="res-type"
              className={selectClass}
              value={draft.typeId}
              onChange={(e) => {
                const typeId = e.target.value;
                const suggested = types.find((t) => t.id === typeId)?.name ?? '';
                setDraft({ ...draft, typeId, name: autoName ? suggested : draft.name });
              }}
            >
              {types.map((t) => (
                <option key={t.id} value={t.id} disabled={!t.isActive && t.id !== resource?.typeId}>
                  {t.name}
                  {t.isActive ? '' : ' (đã ẩn)'}
                </option>
              ))}
            </select>
          </FormField>
          {!resource && (
            <>
              <FormField id="res-count" label="Số lượng" error={errors.count}>
                <Input
                  id="res-count"
                  type="number"
                  min={1}
                  max={MAX_BULK_RESOURCES}
                  value={bulk.count}
                  onChange={(e) => setBulk({ ...bulk, count: e.target.value })}
                />
              </FormField>
              {count > 1 && (
                <FormField id="res-start" label="Đánh số từ" error={errors.start}>
                  <Input
                    id="res-start"
                    type="number"
                    min={1}
                    value={bulk.start}
                    onChange={(e) => setBulk({ ...bulk, start: e.target.value })}
                  />
                </FormField>
              )}
              {isBulk && draft.name.trim() && (
                <p className="self-end text-sm text-muted-foreground" data-testid="bulk-preview">
                  Sẽ tạo {names.length} tài nguyên: {names[0]} … {names[names.length - 1]}
                </p>
              )}
            </>
          )}
          <div className="space-y-3 sm:col-span-3">
            {submit.error && (
              <>
                <ErrorAlert error={submit.error} />
                {isBulk && (
                  <p className="text-sm text-muted-foreground">
                    Đã tạo {created}/{names.length}. Bấm lưu lại để tạo tiếp, các tài nguyên đã tạo
                    không bị tạo trùng.
                  </p>
                )}
              </>
            )}
            <div className="flex gap-2">
              <Button type="submit" disabled={submit.busy}>
                {submit.busy
                  ? isBulk
                    ? `Đang tạo ${created}/${names.length}…`
                    : 'Đang lưu…'
                  : isBulk
                    ? `Tạo ${names.length} tài nguyên`
                    : 'Lưu tài nguyên'}
              </Button>
              <Button type="button" variant="outline" onClick={onCancel}>
                Hủy
              </Button>
            </div>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** `/catalog/resources`: TO mọi chi nhánh + loại tài nguyên; BM tài nguyên chi nhánh mình. */
export function ResourcesPage() {
  const { user } = useAuth();
  const isOwner = user?.role === 'TENANT_OWNER';
  const fixedBranch = isOwner ? null : (user?.branchId ?? null);
  const [branchId, setBranchId] = useState(fixedBranch ?? '');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Resource | 'new' | null>(null);
  const [typesNonce, setTypesNonce] = useState(0);
  const lookups = useLoad(
    () =>
      Promise.all([
        catalogApi.listBranches({ pageSize: 100 }),
        catalogApi.listResourceTypes({ pageSize: 100 }),
      ]),
    `resource-lookups/${typesNonce}`,
  );
  const { state, reload } = useLoad(
    () => catalogApi.listResources({ page, branchId: branchId || undefined }),
    `resources/${branchId}/${page}`,
  );
  const branches = lookups.state.status === 'ready' ? lookups.state.data[0].items : [];
  const types = lookups.state.status === 'ready' ? lookups.state.data[1].items : [];
  const nameOf = (list: { id: string; name: string }[], id: string) =>
    list.find((x) => x.id === id)?.name ?? '—';

  let body;
  if (state.status === 'loading') body = <ListLoading label="Đang tải tài nguyên…" />;
  else if (state.status === 'error') body = <ListError error={state.error} onRetry={reload} />;
  else if (state.data.items.length === 0)
    body = <EmptyState>Chưa có tài nguyên ở chi nhánh này.</EmptyState>;
  else
    body = (
      <>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className={tableHeadClass}>
                <th scope="col" className="rounded-l-lg px-3 py-3">
                  Tài nguyên
                </th>
                <th scope="col" className="px-3 py-3">
                  Loại
                </th>
                <th scope="col" className="px-3 py-3">
                  Chi nhánh
                </th>
                <th scope="col" className="px-3 py-3">
                  Tình trạng
                </th>
                <th scope="col" className="rounded-r-lg px-3 py-3 text-right">
                  Thao tác
                </th>
              </tr>
            </thead>
            <tbody>
              {state.data.items.map((r) => (
                <tr key={r.id} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-3 font-semibold">
                    {r.name} {!r.isActive && <Badge>Đã ẩn</Badge>}
                  </td>
                  <td className="px-3 py-3">{nameOf(types, r.typeId)}</td>
                  <td className="px-3 py-3">{nameOf(branches, r.branchId)}</td>
                  <td className="px-3 py-3">
                    <Badge>{resourceStatusLabels[r.status]}</Badge>
                  </td>
                  <td className="space-x-2 whitespace-nowrap px-3 py-3 text-right">
                    <Button variant="outline" size="sm" onClick={() => setEditing(r)}>
                      <Pencil /> Sửa
                    </Button>
                    <ToggleButton
                      id={r.id}
                      target={r.status === 'AVAILABLE' ? 'MAINTENANCE' : 'AVAILABLE'}
                      label={r.status === 'AVAILABLE' ? 'Bảo trì' : 'Sẵn sàng lại'}
                      icon={<Wrench />}
                      action={(key) =>
                        catalogApi.setResourceStatus(
                          r.id,
                          r.status === 'AVAILABLE' ? 'MAINTENANCE' : 'AVAILABLE',
                          key,
                        )
                      }
                      onDone={reload}
                    />
                    <ToggleButton
                      id={r.id}
                      target={!r.isActive}
                      label={r.isActive ? 'Ẩn' : 'Hiện lại'}
                      icon={r.isActive ? <EyeOff /> : <Eye />}
                      action={(key) => catalogApi.setResourceActive(r.id, !r.isActive, key)}
                      onDone={reload}
                    />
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
        title="Tài nguyên"
        description="Phòng, giường, thiết bị theo chi nhánh. Bảo trì chỉ ảnh hưởng các ngày chưa công bố."
        actions={
          <Button
            onClick={() => setEditing('new')}
            disabled={
              lookups.state.status !== 'ready' ||
              !types.some((t) => t.isActive) ||
              !branches.some((b) => b.isActive)
            }
            title={
              lookups.state.status === 'ready' && !types.some((t) => t.isActive)
                ? 'Cần ít nhất một loại tài nguyên đang hiện'
                : undefined
            }
          >
            <Plus /> Thêm tài nguyên
          </Button>
        }
      />
      {lookups.state.status === 'error' && (
        <ListError error={lookups.state.error} onRetry={lookups.reload} />
      )}
      {editing && lookups.state.status === 'ready' && (
        <ResourceForm
          key={editing === 'new' ? 'new' : editing.id}
          resource={editing === 'new' ? null : editing}
          branches={branches}
          types={types}
          fixedBranch={fixedBranch}
          onConflict={reload}
          onCancel={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
      <ResourceTypes canEdit={isOwner} onChange={() => setTypesNonce((n) => n + 1)} />
      <Card>
        <CardHeader>
          {isOwner && (
            <label className="flex max-w-sm flex-col gap-1.5 text-sm font-medium">
              Chi nhánh
              <select
                className={selectClass}
                value={branchId}
                onChange={(e) => {
                  setBranchId(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Tất cả chi nhánh</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </CardHeader>
        <CardContent>{body}</CardContent>
      </Card>
    </div>
  );
}
