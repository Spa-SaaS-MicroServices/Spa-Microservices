import { useState, type FormEvent } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { workforceApi, workforceDirectory, type Branch, type Staff, type StaffInput } from './api';
import { branchName, rate } from './format';
import { useMutation, useResource } from './state';
import {
  BranchSelect,
  Empty,
  ErrorNotice,
  Field,
  Pager,
  Resource,
  formGrid,
  heading,
  outlineBadge,
  row,
  rowList,
} from './ui';

type Editor = 'new' | Staff;

export function StaffPage({ tenantId, home }: { tenantId: string; home?: string }) {
  const [filter, setFilter] = useState(home ?? '');
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<Editor>();
  const [notice, setNotice] = useState('');
  const directory = useResource('branches', workforceDirectory.branches);
  const staff = useResource(`${filter}/${page}`, () =>
    workforceApi.staff({ branchId: filter || undefined, page }),
  );
  const branches = directory.state.status === 'ready' ? directory.state.data : [];
  const homeChoices = home ? branches.filter((branch) => branch.id === home) : branches;

  function saved(message: string) {
    setEditor(undefined);
    setNotice(message);
    staff.reload();
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className={heading}>Nhân viên</h1>
        <Button
          onClick={() => {
            setNotice('');
            setEditor('new');
          }}
          disabled={!home && !branches.some((b) => b.isActive)}
        >
          Thêm hồ sơ
        </Button>
      </header>
      {notice && (
        <p role="status" className="text-sm text-primary">
          {notice}
        </p>
      )}
      <Resource resource={directory} loading="Đang tải chi nhánh…">
        {() => null}
      </Resource>
      {!home && (
        <div className="max-w-sm">
          <BranchSelect
            label="Lọc theo chi nhánh gốc"
            branches={branches}
            value={filter}
            placeholder="Tất cả chi nhánh"
            onChange={(value) => {
              setFilter(value);
              setPage(1);
            }}
          />
        </div>
      )}
      {editor && (
        <StaffEditor
          key={editor === 'new' ? 'new' : editor.id}
          tenantId={tenantId}
          branches={homeChoices}
          fixedHome={home}
          defaultBranch={filter}
          staff={editor === 'new' ? undefined : editor}
          onCancel={() => setEditor(undefined)}
          onSaved={() => saved('Đã lưu hồ sơ nhân viên.')}
        />
      )}
      <Card>
        <CardHeader>
          <CardTitle>Hồ sơ nhân sự</CardTitle>
        </CardHeader>
        <CardContent>
          <Resource resource={staff} loading="Đang tải nhân sự…">
            {(data) => (
              <>
                {!data.items.length && <Empty>Chưa có hồ sơ nhân sự ở phạm vi này.</Empty>}
                <ul className={rowList}>
                  {data.items.map((person) => (
                    <StaffRow
                      key={person.id}
                      person={person}
                      branch={branchName(branches, person.branchId)}
                      onEdit={() => {
                        setNotice('');
                        setEditor(person);
                      }}
                      onChanged={() => saved('Đã cập nhật trạng thái nhân viên.')}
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

function StaffRow({
  person,
  branch,
  onEdit,
  onChanged,
}: {
  person: Staff;
  branch: string;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const mutation = useMutation();
  return (
    <li className="py-2">
      <div className={row}>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{person.fullName}</span>
            <Badge className={person.isActive ? undefined : outlineBadge}>
              {person.isActive ? 'Hoạt động' : 'Ngừng hoạt động'}
            </Badge>
          </div>
          <p className="break-words text-sm text-muted-foreground">
            {branch} · {person.phone}
          </p>
          <p className="text-sm">
            {person.serviceIds.length} chuyên môn · Hoa hồng{' '}
            {person.commissionRate === null ? 'theo dịch vụ' : rate(person.commissionRate)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={onEdit}
            disabled={mutation.pending}
            aria-label={`Sửa hồ sơ ${person.fullName}`}
          >
            Sửa hồ sơ
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={mutation.pending}
            onClick={() =>
              void mutation.run(
                !person.isActive,
                (key) => workforceApi.setActive(person.id, !person.isActive, key),
                onChanged,
              )
            }
          >
            {person.isActive ? 'Ngừng hoạt động' : 'Kích hoạt lại'}
          </Button>
        </div>
      </div>
      <ErrorNotice message={mutation.error} />
    </li>
  );
}

function StaffEditor({
  tenantId,
  branches,
  fixedHome,
  defaultBranch,
  staff,
  onCancel,
  onSaved,
}: {
  tenantId: string;
  branches: Branch[];
  fixedHome?: string;
  defaultBranch: string;
  staff?: Staff;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const editableBranches = branches.filter(
    (branch) => branch.isActive || branch.id === staff?.branchId,
  );
  const [branch, setBranch] = useState(
    staff?.branchId ??
      fixedHome ??
      (editableBranches.some((b) => b.id === defaultBranch)
        ? defaultBranch
        : (editableBranches[0]?.id ?? '')),
  );
  const [selected, setSelected] = useState(staff?.serviceIds ?? []);
  const [error, setError] = useState('');
  const services = useResource(branch, () =>
    branch ? workforceDirectory.services(tenantId, branch) : Promise.resolve([]),
  );
  const mutation = useMutation();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    const userId = staff?.userId ?? value('userId');
    const phone = value('phone').replace(/[\s.-]/g, '');
    const fullName = value('fullName');
    const percent = value('rate');
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(userId)) {
      setError('Mã tài khoản phải là UUID hợp lệ.');
      return;
    }
    if (!fullName || !/^0\d{9,10}$/.test(phone)) {
      setError('Nhập họ tên và số điện thoại từ 10 đến 11 chữ số, bắt đầu bằng 0.');
      return;
    }
    const input: StaffInput = {
      userId,
      branchId: branch,
      fullName,
      phone,
      serviceIds: selected,
      commissionRate: percent === '' ? null : Math.round(Number(percent) * 100) / 10000,
    };
    setError('');
    void mutation.run(input, (key) => workforceApi.saveStaff(input, key, staff?.id), onSaved);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{staff ? 'Sửa hồ sơ nhân viên' : 'Thêm hồ sơ nhân viên'}</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <fieldset disabled={mutation.pending} className={`${formGrid} min-w-0`}>
            <Field
              label="Mã tài khoản KTV"
              hint={staff ? undefined : 'Dùng UUID của tài khoản nhân viên đã được cấp.'}
            >
              {(id, hint) => (
                <Input
                  id={id}
                  aria-describedby={hint}
                  name="userId"
                  defaultValue={staff?.userId}
                  readOnly={!!staff}
                  required
                />
              )}
            </Field>
            <BranchSelect
              label="Chi nhánh gốc"
              branches={editableBranches}
              value={branch}
              disabled={!!(staff || fixedHome)}
              onChange={(value) => {
                setBranch(value);
                setSelected([]);
              }}
            />
            <Field label="Họ tên">
              {(id) => (
                <Input
                  id={id}
                  name="fullName"
                  maxLength={120}
                  defaultValue={staff?.fullName}
                  required
                />
              )}
            </Field>
            <Field label="Số điện thoại">
              {(id) => (
                <Input
                  id={id}
                  type="tel"
                  name="phone"
                  autoComplete="tel"
                  defaultValue={staff?.phone}
                  required
                />
              )}
            </Field>
            <Field
              label="Hoa hồng nhân viên (%)"
              hint="Để trống để dùng tỷ lệ dịch vụ. Nhập 0 để áp dụng 0%."
            >
              {(id, hint) => (
                <Input
                  id={id}
                  aria-describedby={hint}
                  type="number"
                  name="rate"
                  min="0"
                  max="100"
                  step="0.01"
                  defaultValue={
                    staff?.commissionRate == null
                      ? ''
                      : Math.round(staff.commissionRate * 10000) / 100
                  }
                />
              )}
            </Field>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Chuyên môn</legend>
              <Resource resource={services} loading="Đang tải dịch vụ…">
                {(options) => {
                  const unavailable = selected.filter(
                    (id) => !options.some((service) => service.id === id),
                  );
                  return (
                    <div className="max-h-44 space-y-2 overflow-auto">
                      {!options.length && !unavailable.length && (
                        <Empty>Chi nhánh chưa có dịch vụ đang hoạt động.</Empty>
                      )}
                      {[
                        ...options.map(({ id, name }) => ({ id, name })),
                        ...unavailable.map((id) => ({
                          id,
                          name: `Dịch vụ không còn áp dụng (${id})`,
                        })),
                      ].map(({ id, name }) => (
                        <label key={id} className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={selected.includes(id)}
                            onChange={(event) =>
                              setSelected(
                                event.target.checked
                                  ? [...selected, id]
                                  : selected.filter((value) => value !== id),
                              )
                            }
                          />
                          <span className="break-all">{name}</span>
                        </label>
                      ))}
                    </div>
                  );
                }}
              </Resource>
            </fieldset>
          </fieldset>
          <ErrorNotice message={error || mutation.error} />
          <div className="flex gap-2">
            <Button
              type="submit"
              disabled={mutation.pending || !branch || services.state.status !== 'ready'}
            >
              {mutation.pending ? 'Đang lưu…' : 'Lưu hồ sơ'}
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
