import { useState, type FormEvent } from 'react';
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
  const submit = useSubmit();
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
  async function toggle(type: Named) {
    if (
      await submit.run(() =>
        catalogApi.setResourceTypeActive(type.id, !type.isActive, crypto.randomUUID()),
      )
    )
      changed();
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
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={submit.busy}
                            onClick={() => toggle(type)}
                          >
                            {type.isActive ? <EyeOff /> : <Eye />}{' '}
                            {type.isActive ? 'Ẩn' : 'Hiện lại'}
                          </Button>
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

function ResourceForm({
  resource,
  branches,
  types,
  fixedBranch,
  onDone,
  onCancel,
}: {
  resource: Resource | null;
  branches: Branch[];
  types: Named[];
  fixedBranch: string | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState({
    name: resource?.name ?? '',
    branchId: resource?.branchId ?? fixedBranch ?? branches[0]?.id ?? '',
    typeId: resource?.typeId ?? types.find((t) => t.isActive)?.id ?? '',
  });
  const [error, setError] = useState('');
  const submit = useSubmit();
  const key = useIdempotencyKey({ id: resource?.id, draft });
  async function save(event: FormEvent) {
    event.preventDefault();
    const name = draft.name.trim();
    if (!name || name.length > 120) return setError('Tên tài nguyên cần 1–120 ký tự.');
    if (!draft.branchId || !draft.typeId) return setError('Chọn chi nhánh và loại tài nguyên.');
    setError('');
    const input = { ...draft, name };
    const saved = await submit.run(() =>
      resource
        ? catalogApi.updateResource(resource.id, input, key)
        : catalogApi.createResource(input, key),
    );
    if (saved) onDone();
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
          <FormField id="res-name" label="Tên tài nguyên" required error={error}>
            <Input
              id="res-name"
              maxLength={120}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </FormField>
          <FormField id="res-branch" label="Chi nhánh" required>
            <select
              id="res-branch"
              className={selectClass}
              value={draft.branchId}
              disabled={!!fixedBranch}
              onChange={(e) => setDraft({ ...draft, branchId: e.target.value })}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="res-type" label="Loại tài nguyên" required>
            <select
              id="res-type"
              className={selectClass}
              value={draft.typeId}
              onChange={(e) => setDraft({ ...draft, typeId: e.target.value })}
            >
              {types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.isActive ? '' : ' (đã ẩn)'}
                </option>
              ))}
            </select>
          </FormField>
          <div className="space-y-3 sm:col-span-3">
            {submit.error && <ErrorAlert error={submit.error} />}
            <div className="flex gap-2">
              <Button type="submit" disabled={submit.busy}>
                {submit.busy ? 'Đang lưu…' : 'Lưu tài nguyên'}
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
  const status = useSubmit();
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
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={status.busy}
                      onClick={async () =>
                        (await status.run(() =>
                          catalogApi.setResourceStatus(
                            r.id,
                            r.status === 'AVAILABLE' ? 'MAINTENANCE' : 'AVAILABLE',
                            crypto.randomUUID(),
                          ),
                        )) && reload()
                      }
                    >
                      <Wrench /> {r.status === 'AVAILABLE' ? 'Bảo trì' : 'Sẵn sàng lại'}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={status.busy}
                      onClick={async () =>
                        (await status.run(() =>
                          catalogApi.setResourceActive(r.id, !r.isActive, crypto.randomUUID()),
                        )) && reload()
                      }
                    >
                      {r.isActive ? <EyeOff /> : <Eye />} {r.isActive ? 'Ẩn' : 'Hiện lại'}
                    </Button>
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
            disabled={lookups.state.status !== 'ready' || types.length === 0}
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
        <CardContent>
          {status.error && <ErrorAlert error={status.error} />}
          {body}
        </CardContent>
      </Card>
    </div>
  );
}
