import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CircleAlert,
  LoaderCircle,
  Mail,
  Phone,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { navigate, portal, safeReturnTo, session, useAuth } from '../../lib/auth';
import { AuthLayout } from '../../components/auth-layout';
import { Brand } from '../../components/brand';
import { FormField } from '../../components/form-field';
import { PasswordInput } from '../../components/password-input';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { validateAuthForm, type FieldErrors } from './validation';

function AuthTop({ register = false }: { register?: boolean }) {
  return (
    <div className="auth-form-top">
      <Brand compact={portal === 'ADMIN'} />
      {portal === 'CUSTOMER' && (
        <nav className="auth-switch" aria-label="Tài khoản khách hàng">
          <a href="/login" aria-current={!register ? 'page' : undefined}>
            Đăng nhập
          </a>
          <a href="/register" aria-current={register ? 'page' : undefined}>
            Đăng ký
          </a>
        </nav>
      )}
    </div>
  );
}
export function Login() {
  const { user } = useAuth();
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const target = safeReturnTo(new URLSearchParams(location.search).get('returnTo'));
  useEffect(() => {
    if (user) navigate(target);
  }, [user, target]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = event.currentTarget;
    const invalid = validateAuthForm(form, 'login');
    setErrors(invalid);
    setError('');
    if (Object.keys(invalid).length) return;
    pending.current = true;
    setBusy(true);
    const data = new FormData(form);
    try {
      await session.login(String(data.get('email')).trim(), String(data.get('password')));
      navigate(target);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <AuthLayout>
      <AuthTop />
      <div className="auth-heading">
        <h1>{portal === 'ADMIN' ? 'Đăng nhập hệ thống nội bộ' : 'Chào mừng bạn trở lại'}</h1>
        <p>
          {portal === 'ADMIN'
            ? 'Đăng nhập bằng tài khoản nhân sự được cấp để bắt đầu phiên làm việc.'
            : 'Một bước gần hơn với trải nghiệm an yên. Đăng nhập để quản lý hồ sơ và lịch hẹn của bạn.'}
        </p>
      </div>
      {portal === 'ADMIN' && (
        <Alert className="mb-6">
          <ShieldCheck />
          <span>Quyền truy cập và chi nhánh làm việc được xác định theo tài khoản của bạn.</span>
        </Alert>
      )}
      <form
        noValidate
        onSubmit={submit}
        className="auth-form"
        aria-label="Đăng nhập"
        onChange={(event) => {
          const name = event.target instanceof HTMLInputElement ? event.target.name : '';
          setErrors((current) => ({ ...current, [name]: '' }));
          setError('');
        }}
      >
        <FormField
          id="login-email"
          label={portal === 'ADMIN' ? 'Email công việc' : 'Địa chỉ email'}
          required
          hint={
            portal === 'ADMIN'
              ? 'Sử dụng email được quản trị viên cấp.'
              : 'Email bạn đã dùng để đăng ký tài khoản.'
          }
          error={errors.email}
        >
          <div className="input-icon-wrap">
            <Mail className="field-icon" aria-hidden="true" />
            <Input
              id="login-email"
              name="email"
              type="email"
              autoComplete="username"
              placeholder={portal === 'ADMIN' ? 'tenban@spa.vn' : 'ban@example.com'}
              maxLength={254}
              required
              className="pl-11"
              aria-invalid={!!errors.email}
              aria-describedby="login-email-hint"
              disabled={busy}
            />
          </div>
        </FormField>
        <FormField
          id="login-password"
          label="Mật khẩu"
          required
          hint="Mật khẩu có từ 8 đến 128 ký tự."
          error={errors.password}
        >
          <PasswordInput
            id="login-password"
            name="password"
            autoComplete="current-password"
            placeholder="Nhập mật khẩu của bạn"
            minLength={8}
            maxLength={128}
            required
            aria-invalid={!!errors.password}
            aria-describedby="login-password-hint"
            disabled={busy}
          />
        </FormField>
        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <span>{error}</span>
          </Alert>
        )}
        <Button type="submit" className="h-12 w-full" disabled={busy}>
          {busy ? <LoaderCircle className="animate-spin" /> : null}
          {busy ? 'Đang đăng nhập…' : portal === 'ADMIN' ? 'Đăng nhập cổng vận hành' : 'Đăng nhập'}
          {!busy && <ArrowRight />}
        </Button>
      </form>
      {portal === 'CUSTOMER' && (
        <p className="auth-switch-note">
          Lần đầu đến với An Nhiên?{' '}
          <a href="/register">
            Tạo tài khoản mới <ArrowRight size={13} />
          </a>
        </p>
      )}
      <div className="auth-support-note">
        <ShieldCheck size={15} />
        <p>
          {portal === 'ADMIN'
            ? 'Tài khoản được phân quyền theo vai trò. Nếu chưa được cấp tài khoản, vui lòng liên hệ người quản lý spa.'
            : 'Thông tin hồ sơ luôn gắn với tài khoản của bạn, giúp trải nghiệm chăm sóc được liền mạch hơn.'}
        </p>
      </div>
    </AuthLayout>
  );
}
export function Register() {
  const { user } = useAuth();
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    if (user) navigate('/profile');
  }, [user]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = event.currentTarget;
    const invalid = validateAuthForm(form, 'register');
    setErrors(invalid);
    setError('');
    if (Object.keys(invalid).length) return;
    pending.current = true;
    setBusy(true);
    const data = new FormData(form);
    try {
      await session.register({
        email: String(data.get('email')).trim(),
        password: String(data.get('password')),
        fullName: String(data.get('fullName')).trim(),
        phone: String(data.get('phone')),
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
    <AuthLayout register>
      <AuthTop register />
      <div className="auth-heading">
        <h1>Bắt đầu hành trình an nhiên</h1>
        <p>Tạo tài khoản để quản lý hồ sơ và trải nghiệm chăm sóc dành riêng cho bạn.</p>
      </div>
      <form
        noValidate
        onSubmit={submit}
        className="auth-form"
        aria-label="Đăng ký"
        onChange={(event) => {
          const name = event.target instanceof HTMLInputElement ? event.target.name : '';
          setErrors((current) => ({ ...current, [name]: '' }));
          setError('');
        }}
      >
        <FormField id="register-name" label="Họ và tên" required error={errors.fullName}>
          <div className="input-icon-wrap">
            <UserRound className="field-icon" aria-hidden="true" />
            <Input
              id="register-name"
              name="fullName"
              autoComplete="name"
              placeholder="Họ và tên của bạn"
              maxLength={120}
              required
              className="pl-11"
              aria-invalid={!!errors.fullName}
              aria-describedby={errors.fullName ? 'register-name-hint' : undefined}
              disabled={busy}
            />
          </div>
        </FormField>
        <FormField
          id="register-phone"
          label="Số điện thoại"
          required
          hint="Bắt đầu bằng 0, gồm 10–11 chữ số."
          error={errors.phone}
        >
          <div className="input-icon-wrap">
            <Phone className="field-icon" aria-hidden="true" />
            <Input
              id="register-phone"
              name="phone"
              type="tel"
              autoComplete="tel"
              placeholder="0901 234 567"
              pattern="0[0-9]{9,10}"
              required
              className="pl-11"
              aria-invalid={!!errors.phone}
              aria-describedby="register-phone-hint"
              disabled={busy}
            />
          </div>
        </FormField>
        <FormField id="register-email" label="Địa chỉ email" required error={errors.email}>
          <div className="input-icon-wrap">
            <Mail className="field-icon" aria-hidden="true" />
            <Input
              id="register-email"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="ban@example.com"
              maxLength={254}
              required
              className="pl-11"
              aria-invalid={!!errors.email}
              aria-describedby={errors.email ? 'register-email-hint' : undefined}
              disabled={busy}
            />
          </div>
        </FormField>
        <FormField
          id="register-password"
          label="Mật khẩu"
          required
          hint="Sử dụng từ 8 đến 128 ký tự cho mật khẩu."
          error={errors.password}
        >
          <PasswordInput
            id="register-password"
            name="password"
            autoComplete="new-password"
            placeholder="Tạo mật khẩu của bạn"
            minLength={8}
            maxLength={128}
            required
            aria-invalid={!!errors.password}
            aria-describedby="register-password-hint"
            disabled={busy}
          />
        </FormField>
        <Alert>
          <ShieldCheck />
          <span>
            Email mới luôn tạo hồ sơ mới. Lịch sử đặt tại quầy trước đây không tự chuyển vào tài
            khoản này.
          </span>
        </Alert>
        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <span>{error}</span>
          </Alert>
        )}
        <Button type="submit" className="h-12 w-full" disabled={busy}>
          {busy ? <LoaderCircle className="animate-spin" /> : null}
          {busy ? 'Đang tạo tài khoản…' : 'Tạo tài khoản'}
          {!busy && <ArrowRight />}
        </Button>
      </form>
      <p className="auth-switch-note">
        Đã có tài khoản?{' '}
        <a href="/login">
          <ArrowLeft size={13} /> Đăng nhập
        </a>
      </p>
    </AuthLayout>
  );
}
