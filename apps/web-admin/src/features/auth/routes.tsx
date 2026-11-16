import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { components } from '@spa/contracts/identity';
import { navigate, portal, safeReturnTo, session, useAuth } from '../../lib/auth';
import type { FeatureRoute } from '../../lib/routes';
import { authApi } from './api';

function Login() {
  const { user } = useAuth();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const target = safeReturnTo(new URLSearchParams(location.search).get('returnTo'));
  useEffect(() => {
    if (user) navigate(target);
  }, [user, target]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      await session.login(String(form.get('email')), String(form.get('password')));
      navigate(target);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="auth-card">
      <p className="eyebrow">{portal === 'ADMIN' ? 'DÀNH CHO NHÂN SỰ SPA' : 'CHÀO MỪNG BẠN'}</p>
      <h1>Đăng nhập</h1>
      <p className="muted">
        {portal === 'ADMIN'
          ? 'Quản lý công việc và phiên đăng nhập của bạn.'
          : 'Đăng nhập để đặt lịch và quản lý hồ sơ của bạn.'}
      </p>
      <form onSubmit={submit}>
        <label>
          Email
          <input name="email" type="email" autoComplete="username" maxLength={254} required />
        </label>
        <label>
          Mật khẩu
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            minLength={8}
            maxLength={128}
            required
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button disabled={busy}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập'}</button>
      </form>
      {portal === 'CUSTOMER' && (
        <p>
          Chưa có tài khoản? <a href="/register">Đăng ký</a>
        </p>
      )}
    </section>
  );
}
function Register() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      await session.register({
        email: String(form.get('email')),
        password: String(form.get('password')),
        fullName: String(form.get('fullName')).trim(),
        phone: String(form.get('phone')),
      });
      navigate('/profile');
    } catch (error) {
      setError((error as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="auth-card">
      <p className="eyebrow">TÀI KHOẢN KHÁCH HÀNG</p>
      <h1>Tạo tài khoản</h1>
      <p className="muted">
        Tài khoản mới có hồ sơ riêng. Lịch sử đặt tại quầy trước đây không tự chuyển vào tài khoản
        này.
      </p>
      <form onSubmit={submit}>
        <label>
          Họ và tên
          <input name="fullName" autoComplete="name" maxLength={120} required />
        </label>
        <label>
          Số điện thoại
          <input name="phone" type="tel" autoComplete="tel" pattern="0[0-9]{9,10}" required />
        </label>
        <label>
          Email
          <input name="email" type="email" autoComplete="email" maxLength={254} required />
        </label>
        <label>
          Mật khẩu
          <input
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            required
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button disabled={busy}>{busy ? 'Đang tạo tài khoản…' : 'Đăng ký'}</button>
      </form>
      <p>
        Đã có tài khoản? <a href="/login">Đăng nhập</a>
      </p>
    </section>
  );
}
function Profile() {
  const [profile, setProfile] = useState<components['schemas']['Profile'] | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const lastRequest = useRef({ body: '', key: '' });
  function load() {
    setError('');
    authApi
      .profile()
      .then(setProfile)
      .catch((error) => setError(error.message));
  }
  useEffect(load, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setSaved(false);
    const form = new FormData(event.currentTarget);
    const input = {
      fullName: String(form.get('fullName')).trim(),
      phone: String(form.get('phone')),
      healthNotes: String(form.get('healthNotes')) || null,
    };
    const body = JSON.stringify(input);
    if (lastRequest.current.body !== body) lastRequest.current = { body, key: crypto.randomUUID() };
    try {
      const result = await authApi.updateProfile(input, lastRequest.current.key);
      setProfile(result);
      setSaved(true);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="auth-card">
      <p className="eyebrow">THÔNG TIN CÁ NHÂN</p>
      <h1>Hồ sơ của bạn</h1>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!profile ? (
        <>
          <p role="status">{error ? 'Chưa tải được hồ sơ.' : 'Đang tải hồ sơ…'}</p>
          {error && <button onClick={load}>Thử lại</button>}
        </>
      ) : (
        <form onSubmit={submit}>
          <label>
            Họ và tên
            <input
              name="fullName"
              defaultValue={profile.fullName}
              maxLength={120}
              required
              onChange={() => setSaved(false)}
            />
          </label>
          <label>
            Số điện thoại
            <input
              name="phone"
              type="tel"
              defaultValue={profile.phone}
              pattern="0[0-9]{9,10}"
              required
              onChange={() => setSaved(false)}
            />
          </label>
          <label>
            Lưu ý sức khỏe
            <textarea
              name="healthNotes"
              defaultValue={profile.healthNotes ?? ''}
              maxLength={2000}
              onChange={() => setSaved(false)}
            />
          </label>
          <p className="muted">Chỉ nhập thông tin cần thiết cho việc phục vụ bạn.</p>
          {saved && <p role="status">Đã lưu hồ sơ.</p>}
          <button disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu hồ sơ'}</button>
        </form>
      )}
    </section>
  );
}
export const routes: readonly FeatureRoute[] = [
  { path: '/login', roles: [], public: true, render: () => <Login /> },
  ...(portal === 'CUSTOMER'
    ? [
        { path: '/register', roles: [], public: true, render: () => <Register /> },
        { path: '/profile', roles: ['CUSTOMER'] as const, render: () => <Profile /> },
      ]
    : []),
];
