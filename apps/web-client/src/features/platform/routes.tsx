import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { components } from '@spa/contracts/identity';
import type { FeatureRoute } from '../../lib/routes';
import { apiBaseUrl, adminLoginUrl } from '../../lib/config';
type Plan = components['schemas']['Plan'];
function RegisterSpa() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const attempt = useRef({ fingerprint: '', key: '' });
  useEffect(() => {
    let live = true;
    fetch(`${apiBaseUrl}/identity/public/plans?pageSize=100`)
      .then(async (r) => {
        if (!r.ok) throw new Error('Chưa tải được các gói sử dụng.');
        return r.json();
      })
      .then((p) => {
        if (live) setPlans(p.items);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting.current) return;
    const fields = new FormData(e.currentTarget),
      file = fields.get('document');
    if (!(file instanceof File) || file.size === 0 || file.size > 10485760) {
      setError('Vui lòng chọn giấy phép JPEG/PNG/PDF tối đa 10 MiB.');
      return;
    }
    const application: Record<string, string> = {};
    fields.forEach((v, k) => {
      if (k !== 'document') application[k] = String(v);
    });
    const body = new FormData();
    body.set('application', JSON.stringify(application));
    body.set('document', file);
    setBusy(true);
    submitting.current = true;
    setError('');
    try {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const fingerprint =
        JSON.stringify(application) + Array.from(new Uint8Array(digest)).join(',');
      if (attempt.current.fingerprint !== fingerprint)
        attempt.current = { fingerprint, key: crypto.randomUUID() };
      const r = await fetch(`${apiBaseUrl}/identity/tenant-applications`, {
        method: 'POST',
        headers: { 'Idempotency-Key': attempt.current.key },
        body,
      });
      const value = await r.json();
      if (!r.ok) throw new Error(value.message ?? 'Chưa thể gửi đăng ký.');
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  if (done)
    return (
      <section className="spa-registration">
        <div className="registration-success">
          <span className="discovery-kicker">SPASAAS · ĐĂNG KÝ THÀNH CÔNG</span>
          <h1>Hồ sơ đã được tiếp nhận</h1>
          <p>
            Quản trị sẽ đối chiếu giấy phép và thông tin spa. Sau khi được duyệt, spa được kích hoạt
            và bắt đầu kỳ hạn gói đã chọn.
          </p>
          <p>
            Bạn có thể đăng nhập cổng quản trị bằng email và mật khẩu vừa đăng ký để theo dõi hồ sơ.
          </p>
          <a className="registration-button" href={adminLoginUrl}>
            Đăng nhập cổng quản trị
          </a>
          <a href="/">Về trang chủ</a>
        </div>
      </section>
    );
  return (
    <section className="spa-registration">
      <aside>
        <span className="discovery-kicker">PHÁT TRIỂN SPA CÙNG SPASAAS</span>
        <h1>
          Một không gian.
          <br />
          Vận hành trọn vẹn.
        </h1>
        <p>
          Quản lý chi nhánh, đội ngũ, lịch hẹn và chăm sóc khách hàng trên nền tảng dành cho spa.
        </p>
        <img src="/images/spa-wellness.jpg" alt="Không gian spa thư giãn" />
        <ol>
          <li>Chọn gói phù hợp</li>
          <li>Gửi thông tin và giấy phép</li>
          <li>Được duyệt và bắt đầu sử dụng</li>
        </ol>
      </aside>
      <form onSubmit={submit}>
        <h2>Đăng ký spa của bạn</h2>
        <p>Thông tin pháp lý chỉ dành cho chủ spa và quản trị đối chiếu.</p>
        {error && (
          <p role="alert" className="registration-error">
            {error}
          </p>
        )}
        <fieldset disabled={busy}>
          <legend>01 · Chọn gói sử dụng</legend>
          <div className="registration-plans">
            {plans.map((p, i) => (
              <label key={p.id}>
                <input type="radio" name="planId" value={p.id} required defaultChecked={i === 0} />
                <strong>{p.name}</strong>
                <span>
                  {p.price.toLocaleString('vi-VN')} ₫ / {p.periodDays} ngày
                </span>
                <small>
                  {p.maxBranches} chi nhánh · {p.maxStaff} tài khoản nhân sự
                </small>
              </label>
            ))}
          </div>
          <p>Kỳ hạn bắt đầu khi hồ sơ được duyệt.</p>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>02 · Thông tin spa và pháp lý</legend>
          <div className="registration-fields">
            {[
              ['name', 'Tên spa', 'text', 120],
              ['subdomain', 'Subdomain (chữ thường, số, dấu gạch ngang)', 'text', 63],
              ['legalName', 'Tên doanh nghiệp / hộ kinh doanh', 'text', 200],
              ['taxCode', 'Mã số thuế (10 hoặc 13 số)', 'text', 13],
              ['address', 'Địa chỉ đăng ký', 'text', 500],
              ['representativeName', 'Người đại diện', 'text', 120],
              ['representativeTitle', 'Chức danh', 'text', 120],
              ['representativePhone', 'Điện thoại', 'tel', 11],
            ].map(([name, label, type, max]) => (
              <label key={name}>
                {label}
                <input
                  name={String(name)}
                  type={String(type)}
                  maxLength={Number(max)}
                  required
                  pattern={
                    name === 'taxCode'
                      ? '[0-9]{10}|[0-9]{13}'
                      : name === 'representativePhone'
                        ? '0[0-9]{9,10}'
                        : name === 'subdomain'
                          ? '[a-z0-9]+(-[a-z0-9]+)*'
                          : undefined
                  }
                />
              </label>
            ))}
          </div>
          <label>
            Giấy phép kinh doanh (JPEG/PNG/PDF · tối đa 10 MiB)
            <input
              type="file"
              name="document"
              accept="image/jpeg,image/png,application/pdf"
              required
            />
          </label>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>03 · Tài khoản chủ spa</legend>
          <div className="registration-fields">
            <label>
              Email
              <input name="email" type="email" maxLength={254} required autoComplete="email" />
            </label>
            <label>
              Mật khẩu
              <input
                name="password"
                type="password"
                minLength={8}
                maxLength={128}
                required
                autoComplete="new-password"
              />
            </label>
          </div>
          <label className="registration-consent">
            <input type="checkbox" required />
            Tôi xác nhận thông tin đăng ký đúng và đồng ý để quản trị đối chiếu hồ sơ.
          </label>
        </fieldset>
        <button className="registration-button" disabled={busy || plans.length === 0}>
          {busy ? 'Đang gửi hồ sơ…' : 'Gửi đăng ký spa'}
        </button>
      </form>
    </section>
  );
}
export const routes: readonly FeatureRoute[] = [
  { path: '/register-spa', roles: [], public: true, render: () => <RegisterSpa /> },
];
