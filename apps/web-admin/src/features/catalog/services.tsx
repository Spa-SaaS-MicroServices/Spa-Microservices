import { useState, type FormEvent } from 'react';
import { Boxes, Eye, EyeOff, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { FormField } from '../../components/form-field';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { useAuth } from '../../lib/auth';
import {
  catalogApi,
  type Branch,
  type Named,
  type Requirements,
  type Resource,
  type Service,
  type ServiceInput,
} from './api';
import {
  EmptyState,
  ErrorAlert,
  ListError,
  ListLoading,
  PageHeader,
  Pager,
  ToggleButton,
  formatVnd,
  selectClass,
  vndDigits,
  tableHeadClass,
  useIdempotencyKey,
  useLoad,
  useSubmit,
} from './shared';

interface Draft {
  name: string;
  categoryId: string;
  description: string;
  durationMinutes: string;
  basePrice: string;
  commissionRate: string;
  imageUrl: string;
}
const toDraft = (s: Service | null): Draft => ({
  name: s?.name ?? '',
  categoryId: s?.categoryId ?? '',
  description: s?.description ?? '',
  durationMinutes: s ? String(s.durationMinutes) : '60',
  basePrice: s ? String(s.basePrice) : '',
  commissionRate:
    s?.commissionRate === null || !s ? '' : String(Math.round(s.commissionRate * 10000) / 100),
  imageUrl: s?.imageUrl ?? '',
});

/** BR05 checks for quick feedback; the server is authoritative. Rate entered as percent. */
export function validateService(draft: Draft): {
  input?: ServiceInput;
  errors: Record<string, string>;
} {
  const errors: Record<string, string> = {};
  const name = draft.name.trim();
  if (!name || name.length > 120) errors.name = 'Tên dịch vụ cần 1–120 ký tự.';
  const duration = Number(draft.durationMinutes);
  if (!Number.isInteger(duration) || duration < 1 || duration > 600)
    errors.durationMinutes = 'Thời lượng là số nguyên 1–600 phút.';
  const digits = vndDigits(draft.basePrice.trim());
  const price = Number(digits);
  if (!/^\d+$/.test(digits) || price > 999_999_999)
    errors.basePrice = 'Giá là số nguyên VNĐ từ 0 đến 999.999.999.';
  let commissionRate: number | null = null;
  if (draft.commissionRate.trim()) {
    const percent = Number(draft.commissionRate);
    const rate = Math.round(percent * 100) / 10000;
    if (
      !Number.isFinite(percent) ||
      percent < 0 ||
      percent > 100 ||
      Math.abs(rate * 10000 - percent * 100) > 1e-6
    )
      errors.commissionRate = 'Tỷ lệ 0–100%, tối đa 2 chữ số thập phân.';
    else commissionRate = rate;
  }
  const description = draft.description.trim();
  if (description.length > 2000) errors.description = 'Mô tả tối đa 2000 ký tự.';
  const imageUrl = draft.imageUrl.trim();
  if (imageUrl && !/^https?:\/\/\S+$/.test(imageUrl))
    errors.imageUrl = 'Đường dẫn ảnh phải bắt đầu bằng http(s)://';
  if (Object.keys(errors).length) return { errors };
  return {
    errors,
    input: {
      name,
      categoryId: draft.categoryId || null,
      description: description || null,
      durationMinutes: duration,
      basePrice: price,
      commissionRate,
      imageUrl: imageUrl || null,
    },
  };
}

function ServiceForm({
  service,
  categories,
  onDone,
  onCancel,
  onConflict,
}: {
  service: Service | null;
  categories: Named[];
  onDone: () => void;
  onCancel: () => void;
  onConflict: () => void;
}) {
  const [draft, setDraft] = useState(() => toDraft(service));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = useSubmit(onConflict);
  const key = useIdempotencyKey({ id: service?.id, draft });
  const field = (name: keyof Draft) => ({
    value: draft[name],
    onChange: (e: { target: { value: string } }) => setDraft({ ...draft, [name]: e.target.value }),
  });
  async function save(event: FormEvent) {
    event.preventDefault();
    const result = validateService(draft);
    setErrors(result.errors);
    if (!result.input) return;
    const input = result.input;
    const saved = await submit.run(() =>
      service
        ? catalogApi.updateService(service.id, input, key)
        : catalogApi.createService(input, key),
    );
    if (saved) onDone();
  }
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-lg">
          {service ? `Sửa ${service.name}` : 'Thêm dịch vụ'}
        </CardTitle>
        <Button variant="ghost" size="icon" aria-label="Đóng biểu mẫu" onClick={onCancel}>
          <X />
        </Button>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} noValidate className="grid gap-4 sm:grid-cols-2">
          <FormField id="svc-name" label="Tên dịch vụ" required error={errors.name}>
            <Input id="svc-name" maxLength={120} {...field('name')} />
          </FormField>
          <FormField id="svc-category" label="Nhóm dịch vụ">
            <select id="svc-category" className={selectClass} {...field('categoryId')}>
              <option value="">Không thuộc nhóm</option>
              {categories.map((c) => (
                // Không chuyển dịch vụ sang nhóm đã ẩn (server trả 409); giữ nhóm hiện tại thì được.
                <option
                  key={c.id}
                  value={c.id}
                  disabled={!c.isActive && c.id !== service?.categoryId}
                >
                  {c.name}
                  {c.isActive ? '' : ' (đã ẩn)'}
                </option>
              ))}
            </select>
          </FormField>
          <FormField
            id="svc-duration"
            label="Thời lượng (phút)"
            required
            error={errors.durationMinutes}
          >
            <Input id="svc-duration" inputMode="numeric" {...field('durationMinutes')} />
          </FormField>
          <FormField
            id="svc-price"
            label="Giá cơ bản (VNĐ)"
            required
            error={errors.basePrice}
            hint="Đổi giá chỉ áp dụng cho ngày chưa công bố."
          >
            <Input id="svc-price" inputMode="numeric" {...field('basePrice')} />
          </FormField>
          <FormField
            id="svc-rate"
            label="Hoa hồng dịch vụ (%)"
            error={errors.commissionRate}
            hint="Để trống nếu không áp dụng."
          >
            <Input id="svc-rate" inputMode="decimal" {...field('commissionRate')} />
          </FormField>
          <FormField id="svc-image" label="Ảnh (URL)" error={errors.imageUrl}>
            <Input id="svc-image" {...field('imageUrl')} />
          </FormField>
          <div className="sm:col-span-2">
            <FormField id="svc-description" label="Mô tả" error={errors.description}>
              <Textarea id="svc-description" maxLength={2000} {...field('description')} />
            </FormField>
          </div>
          <div className="space-y-3 sm:col-span-2">
            {submit.error && <ErrorAlert error={submit.error} />}
            <div className="flex gap-2">
              <Button type="submit" disabled={submit.busy}>
                {submit.busy ? 'Đang lưu…' : 'Lưu dịch vụ'}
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

export interface Shortage {
  branchName: string;
  resourceTypeId: string;
  quantity: number;
  available: number;
}
/**
 * Chi nhánh đang hoạt động không đủ tài nguyên cho định mức. Chỉ đếm tài nguyên đang hiện và
 * AVAILABLE — đúng những gì booking dùng được. Chỉ cảnh báo, không chặn lưu: tài nguyên có thể
 * được thêm sau và chỉ ảnh hưởng các ngày công bố sau đó.
 */
export function requirementShortages(
  items: Requirements['items'],
  branches: Pick<Branch, 'id' | 'name' | 'isActive'>[],
  resources: Pick<Resource, 'branchId' | 'typeId' | 'isActive' | 'status'>[],
  hiddenTypeIds: ReadonlySet<string> = new Set(),
): Shortage[] {
  const shortages: Shortage[] = [];
  for (const branch of branches.filter((b) => b.isActive))
    for (const item of items) {
      // Loại đã ẩn: snapshot bỏ cả loại lẫn tài nguyên của nó → coi như không có cái nào.
      const available = hiddenTypeIds.has(item.resourceTypeId)
        ? 0
        : resources.filter(
            (r) =>
              r.branchId === branch.id &&
              r.typeId === item.resourceTypeId &&
              r.isActive &&
              r.status === 'AVAILABLE',
          ).length;
      if (available < item.quantity)
        shortages.push({
          branchName: branch.name,
          resourceTypeId: item.resourceTypeId,
          quantity: item.quantity,
          available,
        });
    }
  return shortages;
}

/** FR-RES-02: định mức loại tài nguyên cho dịch vụ (TO/BM). */
export function RequirementsEditor({
  service,
  onClose,
}: {
  service: Service;
  onClose: () => void;
}) {
  const { state, reload } = useLoad(
    () =>
      Promise.all([
        catalogApi.getRequirements(service.id),
        catalogApi.listResourceTypes({ pageSize: 100 }),
        // Chỉ để cảnh báo thiếu tài nguyên: lỗi ở đây không được chặn việc sửa định mức.
        Promise.all([
          catalogApi.listBranches({ pageSize: 100 }),
          catalogApi.listAllResources(),
        ]).catch(() => null),
      ]),
    `requirements/${service.id}`,
  );
  const [rows, setRows] = useState<Requirements['items'] | null>(null);
  const [message, setMessage] = useState('');
  const submit = useSubmit();
  const current = rows ?? (state.status === 'ready' ? state.data[0].items : []);
  const key = useIdempotencyKey({ id: service.id, current });
  const types = state.status === 'ready' ? state.data[1].items : [];
  const nameOf = (id: string) => types.find((t) => t.id === id)?.name ?? id;
  const shortages =
    state.status === 'ready' && state.data[2]
      ? requirementShortages(
          current,
          state.data[2][0].items,
          state.data[2][1],
          new Set(types.filter((t) => !t.isActive).map((t) => t.id)),
        )
      : [];
  // New rows default to the first active type not used yet (hidden types cannot be required).
  const nextType = types.find((t) => t.isActive && !current.some((r) => r.resourceTypeId === t.id));
  async function save() {
    const seen = new Set(current.map((r) => r.resourceTypeId));
    if (seen.size !== current.length) return setMessage('Mỗi loại tài nguyên chỉ chọn một lần.');
    if (current.some((r) => !Number.isInteger(r.quantity) || r.quantity < 1 || r.quantity > 20))
      return setMessage('Số lượng mỗi loại từ 1 đến 20.');
    setMessage('');
    const saved = await submit.run(() =>
      catalogApi.setRequirements(service.id, { items: current }, key),
    );
    if (saved) {
      setRows(saved.items);
      setMessage('Đã lưu định mức tài nguyên.');
    }
  }
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-lg">Định mức tài nguyên — {service.name}</CardTitle>
        <Button variant="ghost" size="icon" aria-label="Đóng định mức" onClick={onClose}>
          <X />
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {state.status === 'loading' && <ListLoading label="Đang tải định mức…" />}
        {state.status === 'error' && <ListError error={state.error} onRetry={reload} />}
        {state.status === 'ready' && (
          <>
            {current.length === 0 && <EmptyState>Dịch vụ chưa cần tài nguyên nào.</EmptyState>}
            {current.map((row, index) => (
              <div key={`${row.resourceTypeId}-${index}`} className="flex items-center gap-2">
                <select
                  aria-label="Loại tài nguyên"
                  className={selectClass}
                  value={row.resourceTypeId}
                  onChange={(e) =>
                    setRows(
                      current.map((r, i) =>
                        i === index ? { ...r, resourceTypeId: e.target.value } : r,
                      ),
                    )
                  }
                >
                  {!types.some((t) => t.id === row.resourceTypeId) && (
                    <option value={row.resourceTypeId}>{nameOf(row.resourceTypeId)}</option>
                  )}
                  {types.map((t) => (
                    <option key={t.id} value={t.id} disabled={!t.isActive}>
                      {t.name}
                      {t.isActive ? '' : ' (đã ẩn)'}
                    </option>
                  ))}
                </select>
                <Input
                  aria-label="Số lượng"
                  type="number"
                  min={1}
                  max={20}
                  className="w-24"
                  value={row.quantity}
                  onChange={(e) =>
                    setRows(
                      current.map((r, i) =>
                        i === index ? { ...r, quantity: Number(e.target.value) } : r,
                      ),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Bỏ dòng"
                  onClick={() => setRows(current.filter((_, i) => i !== index))}
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!nextType}
                onClick={() =>
                  nextType && setRows([...current, { resourceTypeId: nextType.id, quantity: 1 }])
                }
              >
                <Plus /> Thêm loại tài nguyên
              </Button>
              <Button onClick={save} disabled={submit.busy}>
                {submit.busy ? 'Đang lưu…' : 'Lưu định mức'}
              </Button>
            </div>
            {shortages.length > 0 && (
              <div
                role="alert"
                className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
              >
                <p className="font-semibold">
                  Chưa đủ tài nguyên sẵn sàng, dịch vụ sẽ không có khung giờ ở:
                </p>
                <ul className="mt-1 list-disc pl-5">
                  {shortages.map((s) => (
                    <li key={`${s.branchName}-${s.resourceTypeId}`}>
                      {s.branchName}: có {s.available}/{s.quantity} {nameOf(s.resourceTypeId)}
                      {types.find((t) => t.id === s.resourceTypeId)?.isActive === false &&
                        ' (loại đã ẩn)'}
                    </li>
                  ))}
                </ul>
                <p className="mt-1">Vẫn lưu được; thêm tài nguyên ở trang Tài nguyên.</p>
              </div>
            )}
            {types.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Chưa có loại tài nguyên; chủ spa tạo ở trang Tài nguyên.
              </p>
            )}
            {message && (
              <p role="status" className="text-sm">
                {message}
              </p>
            )}
            {submit.error && <ErrorAlert error={submit.error} />}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** TO quản lý nhóm dịch vụ; BM chỉ xem. */
function Categories({ canEdit, onChange }: { canEdit: boolean; onChange: () => void }) {
  const { state, reload } = useLoad(
    () => catalogApi.listCategories({ pageSize: 100 }),
    'categories',
  );
  const [name, setName] = useState('');
  const submit = useSubmit(() => reload());
  const key = useIdempotencyKey({ name: name.trim() });
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    if (await submit.run(() => catalogApi.createCategory(name.trim(), key))) {
      setName('');
      reload();
      onChange();
    }
  }
  const changed = () => {
    reload();
    onChange();
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Nhóm dịch vụ</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {state.status === 'loading' && <ListLoading label="Đang tải nhóm dịch vụ…" />}
        {state.status === 'error' && <ListError error={state.error} onRetry={reload} />}
        {state.status === 'ready' &&
          (state.data.items.length === 0 ? (
            <EmptyState>Chưa có nhóm dịch vụ.</EmptyState>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {state.data.items.map((c) => (
                <li key={c.id}>
                  <span className="inline-flex items-center gap-1">
                    <Badge>
                      {c.name}
                      {!c.isActive && ' (đã ẩn)'}
                    </Badge>
                    {canEdit && (
                      <ToggleButton
                        id={c.id}
                        target={!c.isActive}
                        label={`${c.isActive ? 'Ẩn' : 'Hiện'} nhóm ${c.name}`}
                        icon={c.isActive ? <EyeOff /> : <Eye />}
                        action={(key) => catalogApi.setCategoryActive(c.id, !c.isActive, key)}
                        onDone={changed}
                      />
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ))}
        {canEdit && (
          <form onSubmit={add} className="flex gap-2">
            <Input
              aria-label="Tên nhóm mới"
              placeholder="Tên nhóm mới"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" variant="outline" disabled={submit.busy || !name.trim()}>
              <Plus /> Thêm nhóm
            </Button>
          </form>
        )}
        {submit.error && <ErrorAlert error={submit.error} />}
      </CardContent>
    </Card>
  );
}

/** `/catalog/services`: TO CRUD; BM xem + định mức; RC chỉ xem. */
export function ServicesPage() {
  const { user } = useAuth();
  const role = user?.role;
  const isOwner = role === 'TENANT_OWNER';
  const canSeeCategories = isOwner || role === 'BRANCH_MANAGER';
  const [query, setQuery] = useState({ q: '', page: 1 });
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Service | 'new' | null>(null);
  const [requirementsOf, setRequirementsOf] = useState<Service | null>(null);
  const [categoryNonce, setCategoryNonce] = useState(0);
  const { state, reload } = useLoad(
    () => catalogApi.listServices(query),
    `services/${query.q}/${query.page}`,
  );
  const categories = useLoad(
    () =>
      canSeeCategories
        ? catalogApi.listCategories({ pageSize: 100 })
        : Promise.resolve({ items: [], page: 1, pageSize: 100, total: 0 }),
    `service-categories/${categoryNonce}`,
  );
  const categoryList = categories.state.status === 'ready' ? categories.state.data.items : [];
  const categoryName = (id: string | null) =>
    id ? (categoryList.find((c) => c.id === id)?.name ?? '—') : '—';

  let body;
  if (state.status === 'loading') body = <ListLoading label="Đang tải dịch vụ…" />;
  else if (state.status === 'error') body = <ListError error={state.error} onRetry={reload} />;
  else if (state.data.items.length === 0)
    body = (
      <EmptyState>{query.q ? 'Không có dịch vụ phù hợp.' : 'Chưa có dịch vụ nào.'}</EmptyState>
    );
  else
    body = (
      <>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className={tableHeadClass}>
                <th scope="col" className="rounded-l-lg px-3 py-3">
                  Dịch vụ
                </th>
                {canSeeCategories && (
                  <th scope="col" className="px-3 py-3">
                    Nhóm
                  </th>
                )}
                <th scope="col" className="px-3 py-3">
                  Thời lượng
                </th>
                <th scope="col" className="px-3 py-3 text-right">
                  Giá hiện tại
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
              {state.data.items.map((s) => (
                <tr key={s.id} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-3 font-semibold">{s.name}</td>
                  {canSeeCategories && <td className="px-3 py-3">{categoryName(s.categoryId)}</td>}
                  <td className="px-3 py-3">{s.durationMinutes} phút</td>
                  <td className="px-3 py-3 text-right font-semibold text-primary">
                    {formatVnd(s.basePrice)}
                  </td>
                  <td className="px-3 py-3">
                    <Badge>{s.isActive ? 'Đang bán' : 'Đã ẩn'}</Badge>
                  </td>
                  <td className="space-x-2 whitespace-nowrap px-3 py-3 text-right">
                    {canSeeCategories && (
                      <Button variant="outline" size="sm" onClick={() => setRequirementsOf(s)}>
                        <Boxes /> Định mức
                      </Button>
                    )}
                    {isOwner && (
                      <>
                        <Button variant="outline" size="sm" onClick={() => setEditing(s)}>
                          <Pencil /> Sửa
                        </Button>
                        <ToggleButton
                          id={s.id}
                          target={!s.isActive}
                          label={s.isActive ? 'Ẩn' : 'Hiện lại'}
                          icon={s.isActive ? <EyeOff /> : <Eye />}
                          action={(key) => catalogApi.setServiceActive(s.id, !s.isActive, key)}
                          onDone={reload}
                        />
                      </>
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
          onPage={(page) => setQuery({ ...query, page })}
        />
      </>
    );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dịch vụ"
        description="Danh mục dịch vụ, giá cơ bản và tài nguyên cần cho mỗi lượt phục vụ."
        actions={
          isOwner && (
            <Button onClick={() => setEditing('new')}>
              <Plus /> Thêm dịch vụ
            </Button>
          )
        }
      />
      {editing && (
        <ServiceForm
          key={editing === 'new' ? 'new' : editing.id}
          service={editing === 'new' ? null : editing}
          categories={categoryList}
          onConflict={reload}
          onCancel={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
      {requirementsOf && (
        <RequirementsEditor
          key={requirementsOf.id}
          service={requirementsOf}
          onClose={() => setRequirementsOf(null)}
        />
      )}
      {canSeeCategories && (
        <Categories canEdit={isOwner} onChange={() => setCategoryNonce((n) => n + 1)} />
      )}
      <Card>
        <CardHeader>
          <form
            role="search"
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setQuery({ q: search.trim(), page: 1 });
            }}
          >
            <Input
              aria-label="Tìm dịch vụ"
              placeholder="Tìm theo tên dịch vụ"
              value={search}
              maxLength={120}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Button type="submit" variant="outline">
              <Search /> Tìm
            </Button>
          </form>
        </CardHeader>
        <CardContent>{body}</CardContent>
      </Card>
    </div>
  );
}
