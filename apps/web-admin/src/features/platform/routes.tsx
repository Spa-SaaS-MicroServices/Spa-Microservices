import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useAuth } from '../../lib/auth';
import type { FeatureRoute } from '../../lib/routes';
import { get, useWrite, staffAccount, document as legalDocument, type S, type Page } from './api';
import { catalogApi } from '../catalog/api';
import { workforceApi } from '../workforce/api';
import { http } from '../../lib/http';

const status: Record<string, string> = {
  PENDING: 'Chờ duyệt',
  REJECTED: 'Từ chối',
  ACTIVE: 'Hoạt động',
  TRIAL: 'Dùng thử',
  PAST_DUE: 'Quá hạn',
  SUSPENDED: 'Đình chỉ',
};
const date = (x: string | null | undefined) => (x ? new Date(x).toLocaleString('vi-VN') : '—');
const money = (x: number) => x.toLocaleString('vi-VN') + ' ₫';
function useData<T>(path: string, load?: () => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    setError('');
    (load ? load() : get<T>(path))
      .then((v) => {
        if (live) setData(v);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [path, version]);
  return { data, error, reload: () => setVersion((v) => v + 1) };
}
function Shell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <section className="platform-page">
      <header>
        <p className="platform-eyebrow">SPASAAS · QUẢN TRỊ</p>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </header>
      {children}
    </section>
  );
}
function Notice({ error, message }: { error?: string; message?: string }) {
  return (
    <>
      {error && (
        <p role="alert" className="platform-error">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="platform-success">
          {message}
        </p>
      )}
    </>
  );
}
function Field({
  label,
  name,
  type = 'text',
  value,
  required = true,
}: {
  label: string;
  name: string;
  type?: string;
  value?: string | number;
  required?: boolean;
}) {
  return (
    <label>
      {label}
      <input
        name={name}
        type={type}
        defaultValue={value}
        required={required}
        min={type === 'number' ? 0 : undefined}
        max={name === 'commissionRate' ? 1 : undefined}
        step={name === 'commissionRate' ? 0.0001 : undefined}
      />
    </label>
  );
}
function values(f: FormData) {
  const v: Record<string, FormDataEntryValue> = {};
  f.forEach((value, key) => {
    v[key] = value;
  });
  return v;
}
function data(e: FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return values(new FormData(e.currentTarget));
}
function Reason() {
  return (
    <label>
      Lý do
      <textarea name="reason" required maxLength={500} placeholder="Ghi rõ căn cứ thực hiện" />
    </label>
  );
}
function Paged({
  total,
  page,
  setPage,
}: {
  total: number;
  page: number;
  setPage: (n: number) => void;
}) {
  return (
    <div className="platform-pagination">
      <span>{total} kết quả</span>
      <button disabled={page === 1} onClick={() => setPage(page - 1)}>
        Trước
      </button>
      <span>Trang {page}</span>
      <button disabled={page * 20 >= total} onClick={() => setPage(page + 1)}>
        Sau
      </button>
    </div>
  );
}
function Badge({ value }: { value: string }) {
  return <span className={`platform-badge status-${value}`}>{status[value] ?? value}</span>;
}
function Overview() {
  const { data: d, error } = useData<S['AdminOverview']>('admin/overview');
  return (
    <Shell title="Tổng quan nền tảng" subtitle="Theo dõi spa và xử lý hồ sơ cần duyệt.">
      <Notice error={error} />
      {d ? (
        <>
          <div className="platform-stats">
            {[
              ['Tổng số spa', d.tenants],
              ['Hồ sơ chờ duyệt', d.pendingReviews],
              ['Đang hoạt động', d.activeTenants],
              ['Đình chỉ', d.suspendedTenants],
            ].map(([k, v]) => (
              <article key={k}>
                <span>{k}</span>
                <strong>{v}</strong>
              </article>
            ))}
          </div>
          <div className="platform-grid">
            <a className="platform-card" href="/platform/tenants">
              <h2>Duyệt hồ sơ spa</h2>
              <p>Đối chiếu giấy phép, kích hoạt và quản lý kỳ sử dụng.</p>
            </a>
            <a className="platform-card" href="/platform/plans">
              <h2>Gói sử dụng</h2>
              <p>{d.activePlans} gói đang mở · Quản lý kỳ hạn và hạn mức.</p>
            </a>
            <a className="platform-card" href="/platform/owners">
              <h2>Tài khoản chủ spa</h2>
              <p>
                {d.owners} tài khoản · {d.disabledOwners} đang khóa.
              </p>
            </a>
          </div>
        </>
      ) : (
        <p role="status">Đang tải tổng quan…</p>
      )}
    </Shell>
  );
}
function Tenants() {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState(() => {
    const value = new URLSearchParams(location.search).get('status') ?? '';
    return value in status ? value : '';
  });
  const [page, setPage] = useState(1);
  const { data: d, error } = useData<Page<S['AdminTenant']>>(
    `admin/tenants?page=${page}&pageSize=20&q=${encodeURIComponent(q)}${filter ? `&status=${filter}` : ''}`,
  );
  return (
    <Shell
      title="Duyệt hồ sơ & quản lý spa"
      subtitle="Xem giấy phép, duyệt hoặc từ chối hồ sơ đăng ký và quản lý trạng thái spa."
    >
      <p>Chọn “Duyệt hồ sơ” để xem thông tin pháp lý và giấy phép trước khi quyết định.</p>
      <div className="platform-toolbar">
        <label>
          Tìm spa
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Tên spa hoặc subdomain"
          />
        </label>
        <label>
          Trạng thái
          <select
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Tất cả trạng thái</option>
            {Object.entries(status).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Notice error={error} />
      <div className="platform-table tenant-review-table">
        <table>
          <thead>
            <tr>
              <th>Spa</th>
              <th>Trạng thái</th>
              <th>Gói / hết hạn</th>
              <th>Hồ sơ</th>
            </tr>
          </thead>
          <tbody>
            {d?.items.map((t) => (
              <tr key={t.id}>
                <td data-label="Spa">
                  <a href={`/platform/tenants/${t.id}`}>
                    <strong>{t.name}</strong>
                  </a>
                  <small>{t.subdomain}</small>
                </td>
                <td data-label="Trạng thái">
                  <Badge value={t.status} />
                </td>
                <td data-label="Gói / hết hạn">
                  {t.subscription?.planName ?? (t.legal ? 'Chờ cấp kỳ hạn' : 'Dữ liệu cũ')}
                  <small>{date(t.subscription?.endAt)}</small>
                </td>
                <td data-label="Hồ sơ">
                  {t.reviewPending
                    ? 'Cần duyệt'
                    : t.legal?.verifiedAt
                      ? 'Đã đối chiếu'
                      : t.legal
                        ? 'Chưa xác minh'
                        : 'Chưa có hồ sơ'}
                  <small>
                    <a href={`/platform/tenants/${t.id}`}>
                      {t.reviewPending ? 'Duyệt hồ sơ' : 'Xem chi tiết'}
                    </a>
                  </small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {d?.total === 0 && <p>Không có spa phù hợp.</p>}
      </div>
      {d && <Paged total={d.total} page={page} setPage={setPage} />}
    </Shell>
  );
}
function LegalPreview({ path }: { path: string }) {
  const [url, setUrl] = useState('');
  const [type, setType] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    let local = '';
    legalDocument(path)
      .then((blob) => {
        if (live) {
          local = URL.createObjectURL(blob);
          setUrl(local);
          setType(blob.type);
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
      if (local) URL.revokeObjectURL(local);
    };
  }, [path]);
  return (
    <div className="legal-preview">
      <Notice error={error} />
      {url ? (
        type === 'application/pdf' ? (
          <>
            <iframe title="Giấy phép pháp lý" src={url} />
            <a href={url} target="_blank" rel="noreferrer">
              Mở tài liệu PDF
            </a>
          </>
        ) : (
          <img src={url} alt="Giấy phép pháp lý do chủ spa cung cấp" />
        )
      ) : (
        !error && <p role="status">Đang tải tài liệu riêng tư…</p>
      )}
    </div>
  );
}
function History({ path }: { path: string }) {
  const [page, setPage] = useState(1);
  const { data: d, error } = useData<Page<S['AdminAudit']>>(
    `${path}${path.includes('?') ? '&' : '?'}page=${page}&pageSize=20`,
  );
  return (
    <>
      <Notice error={error} />
      <div className="platform-table">
        <table>
          <thead>
            <tr>
              <th>Thời gian</th>
              <th>Thao tác</th>
              <th>Người thực hiện</th>
              <th>Lý do</th>
            </tr>
          </thead>
          <tbody>
            {d?.items.map((a) => (
              <tr key={a.id}>
                <td>{date(a.createdAt)}</td>
                <td>{a.action}</td>
                <td>{a.actorEmail ?? 'Hệ thống'}</td>
                <td>{a.reason ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {d?.total === 0 && <p>Chưa có lịch sử.</p>}
      </div>
      {d && <Paged total={d.total} page={page} setPage={setPage} />}
    </>
  );
}
function TenantDetail({ id, mine = false }: { id?: string; mine?: boolean }) {
  const write = useWrite();
  const {
    data: t,
    error,
    reload,
  } = useData<S['AdminTenant']>(mine ? 'tenant/me' : `admin/tenants/${id}`);
  const { data: plans } = useData<Page<S['Plan']>>(
    mine ? 'public/plans?pageSize=100' : 'admin/plans?pageSize=100',
  );
  const [failure, setFailure] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  async function action(e: FormEvent<HTMLFormElement>, renew = false) {
    const v = data(e);
    setBusy(true);
    setFailure('');
    setMessage('');
    try {
      await write(
        `admin/tenants/${t!.id}/${renew ? 'renewals' : 'actions'}`,
        'POST',
        renew
          ? { planId: v.planId, reason: v.reason }
          : { action: v.action, reason: v.reason, verified: v.verified === 'on' },
      );
      setMessage('Đã cập nhật hồ sơ spa.');
      reload();
      setRevision((n) => n + 1);
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell
      title={t?.name ?? 'Hồ sơ spa'}
      subtitle={
        mine
          ? 'Theo dõi duyệt hồ sơ và quyền sử dụng nền tảng.'
          : 'Đối chiếu thông tin pháp lý trước khi duyệt.'
      }
    >
      <Notice error={error || failure} message={message} />
      {t && (
        <>
          <div className="platform-toolbar">
            <Badge value={t.status} />
            <span>{t.subdomain}</span>
            {t.reviewPending && <span>Hồ sơ đang chờ duyệt</span>}
          </div>
          <div className="platform-grid">
            <article className="platform-card">
              <h2>Thông tin pháp lý</h2>
              {t.legal ? (
                <dl>
                  {[
                    ['Doanh nghiệp', t.legal.legalName],
                    ['Mã số thuế', t.legal.taxCode],
                    ['Địa chỉ', t.legal.address],
                    ['Đại diện', t.legal.representativeName],
                    ['Chức danh', t.legal.representativeTitle],
                    ['Điện thoại', t.legal.representativePhone],
                    ['Đã đối chiếu', date(t.legal.verifiedAt)],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p>Tenant từ dữ liệu cũ, chưa có hồ sơ pháp lý.</p>
              )}
            </article>
            <article className="platform-card">
              <h2>Gói và kỳ hạn</h2>
              {t.subscription ? (
                <>
                  <h3>{t.subscription.planName}</h3>
                  <p>
                    {t.subscription.maxBranches} chi nhánh · {t.subscription.maxStaff} tài khoản
                    nhân sự
                  </p>
                  <p>Từ {date(t.subscription.startAt)}</p>
                  <p>Đến {date(t.subscription.endAt)}</p>
                  <small>
                    Giá niêm yết: {money(t.subscription.price)} / {t.subscription.periodDays} ngày
                  </small>
                </>
              ) : (
                <>
                  {t.legal && (
                    <p>
                      Gói đăng ký:{' '}
                      {plans?.items.find((p) => p.id === t.legal!.planId)?.name ??
                        'Đang tải thông tin gói…'}
                    </p>
                  )}
                  <p>
                    {t.status === 'PENDING'
                      ? 'Kỳ hạn bắt đầu sau khi được duyệt.'
                      : 'Chưa cấp kỳ hạn theo quy trình mới.'}
                  </p>
                </>
              )}
              {t.suspensionReason && (
                <p>
                  Lý do đình chỉ:{' '}
                  {t.suspensionReason === 'EXPIRED' ? 'Hết kỳ hạn' : 'Quản trị hệ thống'}
                </p>
              )}
            </article>
          </div>
          {t.legal && (
            <article className="platform-card">
              <h2>Giấy phép pháp lý</h2>
              <LegalPreview
                path={mine ? 'tenant/me/legal-document' : `admin/tenants/${t.id}/legal-document`}
              />
            </article>
          )}
          {!mine && (
            <div className="platform-grid">
              <form className="platform-card platform-form" onSubmit={(e) => action(e)}>
                <h2>Xử lý hồ sơ</h2>
                <label>
                  Thao tác
                  <select name="action" required>
                    {t.reviewPending && (
                      <>
                        <option value="approve">Duyệt hồ sơ</option>
                        <option value="reject">Từ chối hồ sơ</option>
                      </>
                    )}
                    {['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(t.status) && (
                      <option value="suspend">Đình chỉ spa</option>
                    )}
                    {t.status === 'SUSPENDED' && <option value="resume">Mở lại spa</option>}
                  </select>
                </label>
                <label className="platform-check">
                  <input type="checkbox" name="verified" />
                  Tôi đã đối chiếu thông tin và tài liệu pháp lý
                </label>
                <Reason />
                <button
                  disabled={
                    busy ||
                    (!t.reviewPending &&
                      !['ACTIVE', 'TRIAL', 'PAST_DUE', 'SUSPENDED'].includes(t.status))
                  }
                >
                  Xác nhận xử lý
                </button>
              </form>
              <form className="platform-card platform-form" onSubmit={(e) => action(e, true)}>
                <h2>Gia hạn thủ công</h2>
                <label>
                  Gói sử dụng
                  <select name="planId" required>
                    {plans?.items
                      .filter((p) => p.isActive)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.periodDays} ngày
                        </option>
                      ))}
                  </select>
                </label>
                <Reason />
                <p>Kỳ mới nối tiếp kỳ còn hạn. Đình chỉ bởi quản trị cần được mở lại riêng.</p>
                <button disabled={busy || !t.legal?.verifiedAt}>Gia hạn gói</button>
              </form>
            </div>
          )}
          {mine && (
            <p>
              <a href="/platform/legal">Cập nhật / nộp lại hồ sơ pháp lý</a> ·{' '}
              <a href="/catalog/branches">Quản lý chi nhánh</a> ·{' '}
              <a href="/platform/staff">Tài khoản nhân sự</a>
            </p>
          )}
          <article className="platform-card" key={revision}>
            <h2>Lịch sử thay đổi</h2>
            <History path={mine ? 'tenant/me/history' : `admin/audit?tenantId=${t.id}`} />
          </article>
        </>
      )}
    </Shell>
  );
}
function Plans() {
  const write = useWrite();
  const { data: d, error, reload } = useData<Page<S['Plan']>>('admin/plans?pageSize=100');
  const [edit, setEdit] = useState<S['Plan'] | null>(null);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    const form = e.currentTarget,
      v = data(e);
    setBusy(true);
    setFailure('');
    try {
      await write(edit ? `admin/plans/${edit.id}` : 'admin/plans', edit ? 'PUT' : 'POST', {
        ...v,
        price: Number(v.price),
        periodDays: Number(v.periodDays),
        maxBranches: Number(v.maxBranches),
        maxStaff: Number(v.maxStaff),
        isActive: v.isActive === 'on',
      });
      setEdit(null);
      form.reset();
      reload();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell
      title="Gói sử dụng"
      subtitle="Điều kiện được chụp khi cấp kỳ hạn; chỉnh gói không thay đổi kỳ đã cấp."
    >
      <Notice error={error || failure} />
      <div className="platform-grid">
        {d?.items.map((p) => (
          <article className="platform-card" key={p.id}>
            <Badge value={p.isActive ? 'Đang mở' : 'Ngừng nhận'} />
            <h2>{p.name}</h2>
            <p>{p.description}</p>
            <h3>
              {money(p.price)} <small>/ {p.periodDays} ngày</small>
            </h3>
            <p>
              {p.maxBranches} chi nhánh · {p.maxStaff} tài khoản nhân sự
            </p>
            <button onClick={() => setEdit(p)}>Chỉnh sửa gói</button>
          </article>
        ))}
      </div>
      <form className="platform-card platform-form" key={edit?.id ?? 'new'} onSubmit={save}>
        <h2>{edit ? 'Chỉnh sửa gói' : 'Tạo gói mới'}</h2>
        <div className="platform-grid">
          <Field label="Tên gói" name="name" value={edit?.name} />
          <Field label="Mô tả" name="description" value={edit?.description} />
          <Field label="Giá niêm yết (₫)" name="price" type="number" value={edit?.price ?? 0} />
          <Field
            label="Kỳ hạn (ngày)"
            name="periodDays"
            type="number"
            value={edit?.periodDays ?? 30}
          />
          <Field
            label="Giới hạn chi nhánh"
            name="maxBranches"
            type="number"
            value={edit?.maxBranches ?? 1}
          />
          <Field
            label="Giới hạn tài khoản nhân sự"
            name="maxStaff"
            type="number"
            value={edit?.maxStaff ?? 5}
          />
        </div>
        <label className="platform-check">
          <input type="checkbox" name="isActive" defaultChecked={edit?.isActive ?? true} />
          Mở nhận đăng ký / gia hạn
        </label>
        <Reason />
        <div>
          <button disabled={busy}>Lưu gói</button>
          {edit && (
            <button type="button" onClick={() => setEdit(null)}>
              Hủy chỉnh sửa
            </button>
          )}
        </div>
      </form>
    </Shell>
  );
}
function Owners() {
  const write = useWrite();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const {
    data: d,
    error,
    reload,
  } = useData<Page<S['AdminOwner']>>(`admin/owners?page=${page}&q=${encodeURIComponent(q)}`);
  const { data: tenants } = useData<Page<S['AdminTenant']>>('admin/tenants?pageSize=100');
  const [selected, setSelected] = useState<S['AdminOwner']>();
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent<HTMLFormElement>, create = false) {
    const form = e.currentTarget,
      v = data(e);
    setBusy(true);
    setFailure('');
    try {
      if (create) await write('admin/owners', 'POST', v);
      else if (v.action === 'sessions')
        await write(`admin/owners/${selected!.id}/sessions`, 'POST', { reason: v.reason });
      else
        await write(`admin/owners/${selected!.id}/active`, 'PATCH', {
          reason: v.reason,
          isActive: !selected!.isActive,
        });
      setSelected(undefined);
      form.reset();
      reload();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell
      title="Tài khoản chủ spa"
      subtitle="Khóa tài khoản và thu hồi phiên không xóa dữ liệu spa."
    >
      <label>
        Tìm tài khoản
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          placeholder="Email hoặc tên spa"
        />
      </label>
      <Notice error={error || failure} />
      <div className="platform-table">
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Spa</th>
              <th>Trạng thái</th>
              <th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {d?.items.map((o) => (
              <tr key={o.id}>
                <td>{o.email}</td>
                <td>{o.tenantName}</td>
                <td>{o.isActive ? 'Hoạt động' : 'Đã khóa'}</td>
                <td>
                  <button onClick={() => setSelected(o)}>Quản lý</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d && <Paged total={d.total} page={page} setPage={setPage} />}
      <div className="platform-grid">
        {selected && (
          <form className="platform-card platform-form" onSubmit={(e) => save(e)}>
            <h2>{selected.email}</h2>
            <label>
              Thao tác
              <select name="action">
                <option value="active">
                  {selected.isActive ? 'Khóa tài khoản' : 'Mở tài khoản'}
                </option>
                <option value="sessions">Thu hồi toàn bộ phiên</option>
              </select>
            </label>
            <Reason />
            <button disabled={busy}>Xác nhận</button>
          </form>
        )}
        <form className="platform-card platform-form" onSubmit={(e) => save(e, true)}>
          <h2>Cấp tài khoản chủ spa</h2>
          <label>
            Spa
            <select name="tenantId" required>
              {tenants?.items.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <Field label="Email" name="email" type="email" />
          <Field label="Mật khẩu ban đầu" name="password" type="password" />
          <Reason />
          <button disabled={busy}>Tạo tài khoản</button>
        </form>
      </div>
    </Shell>
  );
}
function StaffAccounts() {
  const write = useWrite();
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const {
    data: d,
    error,
    reload,
  } = useData<Page<S['StaffAccount']>>(`tenant/staff-accounts?page=${page}&pageSize=20`);
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [failure, setFailure] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    catalogApi
      .listBranches({ pageSize: 100 })
      .then((v) =>
        setBranches(
          v.items.filter((b) => user?.role !== 'BRANCH_MANAGER' || b.id === user.branchId),
        ),
      )
      .catch((e) => setFailure(e.message));
  }, [user]);
  async function save(e: FormEvent<HTMLFormElement>) {
    const form = e.currentTarget,
      v = data(e);
    setBusy(true);
    setFailure('');
    setMessage('');
    try {
      await write('tenant/staff-accounts', 'POST', v);
      form.reset();
      reload();
      setMessage('Đã cấp tài khoản đăng nhập. Có thể tạo hồ sơ làm việc bên dưới.');
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell
      title="Tài khoản nhân sự"
      subtitle="Cấp tài khoản đăng nhập, khóa hoặc mở tài khoản và tạo hồ sơ làm việc cho nhân sự."
    >
      <Notice error={error || failure} message={message} />
      <div className="platform-table">
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Vai trò</th>
              <th>Trạng thái</th>
              <th>Hồ sơ</th>
            </tr>
          </thead>
          <tbody>
            {d?.items.map((a) => (
              <tr key={a.id}>
                <td>{a.email}</td>
                <td>
                  {
                    {
                      BRANCH_MANAGER: 'Quản lý chi nhánh',
                      RECEPTIONIST: 'Lễ tân',
                      STAFF: 'Kỹ thuật viên',
                    }[a.role]
                  }
                </td>
                <td>{a.isActive ? 'Hoạt động' : 'Đã khóa'}</td>
                <td>
                  <a href={`/platform/staff/${a.id}`}>Quản lý</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d && <Paged total={d.total} page={page} setPage={setPage} />}
      <form className="platform-card platform-form" onSubmit={save}>
        <h2>Cấp tài khoản mới</h2>
        <Field label="Email nhân sự" name="email" type="email" />
        <Field label="Mật khẩu ban đầu" name="password" type="password" />
        <label>
          Vai trò
          <select name="role">
            {user?.role === 'TENANT_OWNER' && (
              <option value="BRANCH_MANAGER">Quản lý chi nhánh</option>
            )}
            <option value="RECEPTIONIST">Lễ tân</option>
            <option value="STAFF">Kỹ thuật viên</option>
          </select>
        </label>
        <label>
          Chi nhánh
          <select name="branchId" required>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <button disabled={busy || branches.length === 0}>Tạo tài khoản nhân sự</button>
      </form>
    </Shell>
  );
}
function StaffDetail({ id }: { id: string }) {
  const write = useWrite();
  const {
    data: account,
    error,
    reload,
  } = useData<S['StaffAccount']>('tenant/staff-accounts', () => staffAccount(id));
  const [failure, setFailure] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function active(e: FormEvent<HTMLFormElement>) {
    const v = data(e);
    setBusy(true);
    setFailure('');
    setMessage('');
    try {
      await write(`tenant/staff-accounts/${id}/active`, 'PATCH', {
        isActive: !account!.isActive,
        reason: v.reason,
      });
      reload();
      setMessage('Đã cập nhật tài khoản và thu hồi phiên cũ.');
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function profile(e: FormEvent<HTMLFormElement>) {
    const v = data(e);
    setBusy(true);
    setFailure('');
    try {
      await workforceApi.saveStaff(
        {
          userId: id,
          branchId: account!.branchId,
          fullName: String(v.fullName),
          phone: String(v.phone),
          commissionRate: Number(v.commissionRate),
          serviceIds: [],
        },
        crypto.randomUUID(),
      );
      setMessage('Đã tạo hồ sơ làm việc. Vào mục Nhân viên để phân công dịch vụ và lịch làm.');
    } catch (e) {
      setFailure(
        (e as Error).message +
          ' Tài khoản đăng nhập vẫn được giữ; kiểm tra mục Nhân viên trước khi thử lại.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell title={account?.email ?? 'Tài khoản nhân sự'}>
      <Notice error={error || failure} message={message} />
      {account && (
        <div className="platform-grid">
          <form className="platform-card platform-form" onSubmit={active}>
            <h2>{account.isActive ? 'Khóa tài khoản' : 'Mở tài khoản'}</h2>
            <Reason />
            <button disabled={busy}>Xác nhận</button>
          </form>
          <form className="platform-card platform-form" onSubmit={profile}>
            <h2>Tạo hồ sơ làm việc</h2>
            <p>Chỉ thực hiện khi tài khoản chưa có hồ sơ trong mục Nhân viên.</p>
            <Field label="Họ tên" name="fullName" />
            <Field label="Điện thoại" name="phone" />
            <Field label="Tỷ lệ hoa hồng (0 đến 1)" name="commissionRate" type="number" value={0} />
            <button disabled={busy}>Tạo hồ sơ làm việc</button>
            <a href="/workforce/staff">Xem / phân công nhân viên</a>
          </form>
        </div>
      )}
    </Shell>
  );
}
function LegalUpdate() {
  const { data: t, error } = useData<S['AdminTenant']>('tenant/me');
  const { data: plans } = useData<Page<S['Plan']>>('public/plans?pageSize=100');
  const [failure, setFailure] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const attempt = useRef({ fingerprint: '', key: '' });
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting.current) return;
    const f = new FormData(e.currentTarget),
      file = f.get('document');
    if (!(file instanceof File) || file.size === 0 || file.size > 10485760) {
      setFailure('Vui lòng chọn giấy phép JPEG/PNG/PDF tối đa 10 MiB.');
      return;
    }
    f.delete('document');
    const body = new FormData();
    body.set('application', JSON.stringify(values(f)));
    body.set('document', file!);
    setBusy(true);
    submitting.current = true;
    setFailure('');
    setMessage('');
    try {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const fingerprint = JSON.stringify(values(f)) + Array.from(new Uint8Array(digest)).join(',');
      if (attempt.current.fingerprint !== fingerprint)
        attempt.current = { fingerprint, key: crypto.randomUUID() };
      await (
        await import('../../lib/http')
      ).http('/identity/tenant/me/application', {
        method: 'PUT',
        headers: { 'Idempotency-Key': attempt.current.key },
        body,
      });
      setMessage('Đã nộp hồ sơ, chờ quản trị đối chiếu lại.');
      attempt.current = { fingerprint: '', key: '' };
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <Shell title="Nộp lại hồ sơ pháp lý">
      <Notice error={error || failure} message={message} />
      {t && (
        <form className="platform-card platform-form" onSubmit={save}>
          <p>
            Thay đổi pháp lý cần được duyệt lại. Spa đang hoạt động tiếp tục sử dụng trong thời gian
            chờ.
          </p>
          {[
            ['legalName', 'Tên doanh nghiệp'],
            ['taxCode', 'Mã số thuế'],
            ['address', 'Địa chỉ'],
            ['representativeName', 'Người đại diện'],
            ['representativeTitle', 'Chức danh'],
            ['representativePhone', 'Điện thoại'],
          ].map(([name, label]) => (
            <Field
              key={name}
              name={name}
              label={label}
              value={String(t.legal?.[name as keyof S['LegalProfile']] ?? '')}
            />
          ))}
          <label>
            Gói đã chọn
            <select name="planId" defaultValue={t.subscription?.planId ?? t.legal?.planId} required>
              {t.subscription && !plans?.items.some((p) => p.id === t.subscription!.planId) && (
                <option value={t.subscription.planId}>
                  {t.subscription.planName} (gói đã cấp)
                </option>
              )}
              {plans?.items.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Giấy phép mới (JPEG/PNG/PDF, tối đa 10 MiB)
            <input
              name="document"
              type="file"
              accept="image/jpeg,image/png,application/pdf"
              required
            />
          </label>
          <button disabled={busy}>Nộp hồ sơ</button>
        </form>
      )}
    </Shell>
  );
}
export const routes: readonly FeatureRoute[] = [
  { path: '/platform', roles: ['SUPER_ADMIN'], render: () => <Overview /> },
  { path: '/platform/tenants', roles: ['SUPER_ADMIN'], render: () => <Tenants /> },
  {
    path: '/platform/tenants/:id',
    roles: ['SUPER_ADMIN'],
    render: ({ id }) => <TenantDetail key={id} id={id} />,
  },
  { path: '/platform/plans', roles: ['SUPER_ADMIN'], render: () => <Plans /> },
  { path: '/platform/owners', roles: ['SUPER_ADMIN'], render: () => <Owners /> },
  { path: '/platform/workspace', roles: ['TENANT_OWNER'], render: () => <TenantDetail mine /> },
  { path: '/platform/legal', roles: ['TENANT_OWNER'], render: () => <LegalUpdate /> },
  {
    path: '/platform/staff',
    roles: ['TENANT_OWNER', 'BRANCH_MANAGER'],
    render: () => <StaffAccounts />,
  },
  {
    path: '/platform/staff/:id',
    roles: ['TENANT_OWNER', 'BRANCH_MANAGER'],
    render: ({ id }) => <StaffDetail key={id} id={id} />,
  },
];
