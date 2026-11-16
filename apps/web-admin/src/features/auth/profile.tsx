import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { components } from '@spa/contracts/identity';
import {
  Check,
  CheckCheck,
  CircleAlert,
  HeartPulse,
  Info,
  LoaderCircle,
  LockKeyhole,
  Mail,
  Save,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { FormField } from '../../components/form-field';
import { Alert } from '../../components/ui/alert';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Skeleton } from '../../components/ui/skeleton';
import { Textarea } from '../../components/ui/textarea';
import { authApi } from './api';
import { validateAuthForm, type FieldErrors } from './validation';
type ProfileData = components['schemas']['Profile'];
export function Profile() {
  const { user } = useAuth();
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [fields, setFields] = useState({ fullName: '', phone: '', healthNotes: '' });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const lastRequest = useRef({ body: '', key: '' });
  const dirty =
    !!profile &&
    (fields.fullName !== profile.fullName ||
      fields.phone !== profile.phone ||
      fields.healthNotes !== (profile.healthNotes ?? ''));
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  async function load() {
    setError('');
    try {
      const result = await authApi.profile();
      setProfile(result);
      setFields({
        fullName: result.fullName,
        phone: result.phone,
        healthNotes: result.healthNotes ?? '',
      });
    } catch (error) {
      setError((error as Error).message);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  function update(name: keyof typeof fields, value: string) {
    setFields((current) => ({ ...current, [name]: value }));
    setErrors((current) => ({ ...current, [name]: '' }));
    setSaved(false);
    setError('');
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const invalid = validateAuthForm(event.currentTarget, 'profile');
    setErrors(invalid);
    if (Object.keys(invalid).length) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setSaved(false);
    const input = {
      fullName: fields.fullName.trim(),
      phone: fields.phone,
      healthNotes: fields.healthNotes || null,
    };
    const body = JSON.stringify(input);
    if (lastRequest.current.body !== body) lastRequest.current = { body, key: crypto.randomUUID() };
    try {
      const result = await authApi.updateProfile(input, lastRequest.current.key);
      setProfile(result);
      setFields({
        fullName: result.fullName,
        phone: result.phone,
        healthNotes: result.healthNotes ?? '',
      });
      setSaved(true);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function reset() {
    if (profile)
      setFields({
        fullName: profile.fullName,
        phone: profile.phone,
        healthNotes: profile.healthNotes ?? '',
      });
    setErrors({});
    setSaved(false);
    setError('');
  }
  const initials = (profile?.fullName ?? user?.email ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(-2)
    .map((word) => word[0])
    .join('')
    .toUpperCase();
  return (
    <div className="profile-page">
      <div className="page-heading">
        <p className="eyebrow">KHÔNG GIAN CÁ NHÂN</p>
        <h1>Hồ sơ của bạn</h1>
        <p>Cập nhật thông tin để mỗi trải nghiệm chăm sóc được trọn vẹn hơn.</p>
      </div>
      <div className="profile-grid">
        <aside className="profile-sidebar">
          <Card className="profile-identity">
            <div className="avatar-circle">{initials || <UserRound />}</div>
            <h2>{profile?.fullName ?? 'Tài khoản của bạn'}</h2>
            <p>{user?.email}</p>
            <Badge>
              <UserRound size={12} /> Khách hàng
            </Badge>
          </Card>
          <nav className="profile-section-nav" aria-label="Mục trong hồ sơ">
            <a href="#personal-info">
              <UserRound /> Thông tin cá nhân <Check size={14} />
            </a>
            <a href="#health-notes">
              <HeartPulse /> Lưu ý chăm sóc
            </a>
            <a href="#account-info">
              <ShieldCheck /> Thông tin tài khoản
            </a>
          </nav>
          <div className="profile-privacy">
            <ShieldCheck />
            <p>Chỉ chia sẻ thông tin cần thiết để spa có thể chăm sóc bạn tốt hơn.</p>
          </div>
        </aside>
        <div className="profile-content">
          {error && (
            <Alert variant="destructive">
              <CircleAlert />
              <span>{error}</span>
            </Alert>
          )}
          {saved && (
            <Alert variant="success">
              <CheckCheck />
              <span>Đã lưu hồ sơ thành công.</span>
            </Alert>
          )}
          {!profile ? (
            <Card>
              <CardHeader>
                <CardTitle>Thông tin cá nhân</CardTitle>
              </CardHeader>
              <CardContent>
                {error ? (
                  <div className="empty-state">
                    <p>Chưa tải được hồ sơ.</p>
                    <Button onClick={() => void load()} variant="outline">
                      Thử lại
                    </Button>
                  </div>
                ) : (
                  <div role="status" aria-label="Đang tải hồ sơ">
                    <Skeleton className="mb-6 h-12 w-full" />
                    <Skeleton className="mb-6 h-12 w-full" />
                    <Skeleton className="h-28 w-full" />
                    <span className="sr-only">Đang tải hồ sơ…</span>
                  </div>
                )}
              </CardContent>
            </Card>
          ) : (
            <form noValidate onSubmit={submit} aria-label="Cập nhật hồ sơ">
              <Card id="personal-info">
                <CardHeader>
                  <div className="section-title">
                    <span className="section-icon">
                      <UserRound />
                    </span>
                    <div>
                      <CardTitle>Thông tin cá nhân</CardTitle>
                      <CardDescription>Thông tin liên hệ của bạn trong hệ thống.</CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="profile-form-grid">
                  <FormField id="profile-name" label="Họ và tên" required error={errors.fullName}>
                    <Input
                      id="profile-name"
                      name="fullName"
                      value={fields.fullName}
                      autoComplete="name"
                      maxLength={120}
                      required
                      onChange={(e) => update('fullName', e.target.value)}
                      aria-invalid={!!errors.fullName}
                      aria-describedby={errors.fullName ? 'profile-name-hint' : undefined}
                      disabled={busy}
                    />
                  </FormField>
                  <FormField
                    id="profile-phone"
                    label="Số điện thoại"
                    required
                    hint="Bắt đầu bằng 0, gồm 10–11 chữ số."
                    error={errors.phone}
                  >
                    <Input
                      id="profile-phone"
                      name="phone"
                      type="tel"
                      value={fields.phone}
                      autoComplete="tel"
                      required
                      onChange={(e) => update('phone', e.target.value)}
                      aria-invalid={!!errors.phone}
                      aria-describedby="profile-phone-hint"
                      disabled={busy}
                    />
                  </FormField>
                  <div className="span-full">
                    <FormField
                      id="profile-email"
                      label="Địa chỉ email"
                      hint="Email gắn với tài khoản hiện tại."
                    >
                      <div className="input-icon-wrap">
                        <Mail className="field-icon" aria-hidden="true" />
                        <Input
                          id="profile-email"
                          type="email"
                          value={user?.email ?? ''}
                          readOnly
                          className="bg-muted/40 pl-11 pr-11 text-muted-foreground"
                          aria-describedby="profile-email-hint"
                        />
                        <LockKeyhole
                          size={15}
                          className="absolute right-4 top-4 text-muted-foreground"
                          aria-hidden="true"
                        />
                      </div>
                    </FormField>
                  </div>
                </CardContent>
              </Card>
              <Card id="health-notes" className="mt-5">
                <CardHeader>
                  <div className="section-title">
                    <span className="section-icon">
                      <HeartPulse />
                    </span>
                    <div>
                      <CardTitle>Lưu ý chăm sóc</CardTitle>
                      <CardDescription>Không bắt buộc. Bạn có thể bổ sung khi cần.</CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <FormField
                    id="profile-health"
                    label="Lưu ý sức khỏe"
                    hint="Tối đa 2.000 ký tự. Ví dụ: dị ứng hoặc điểm cần lưu ý khi chăm sóc."
                  >
                    <Textarea
                      id="profile-health"
                      name="healthNotes"
                      value={fields.healthNotes}
                      maxLength={2000}
                      placeholder="Thông tin bạn muốn spa lưu ý…"
                      onChange={(e) => update('healthNotes', e.target.value)}
                      aria-describedby="profile-health-hint"
                      disabled={busy}
                    />
                  </FormField>
                  <p className="character-count">{fields.healthNotes.length}/2.000</p>
                </CardContent>
              </Card>
              <div className="profile-save-bar">
                <span>
                  <Info size={14} />
                  {dirty ? 'Bạn có thay đổi chưa lưu.' : 'Thông tin của bạn đã được cập nhật.'}
                </span>
                <div>
                  <Button variant="outline" onClick={reset} disabled={busy || !dirty}>
                    Hủy thay đổi
                  </Button>
                  <Button type="submit" disabled={busy || !dirty}>
                    {busy ? <LoaderCircle className="animate-spin" /> : <Save />}
                    {busy ? 'Đang lưu…' : 'Lưu thay đổi'}
                  </Button>
                </div>
              </div>
            </form>
          )}
          <Alert id="account-info">
            <ShieldCheck />
            <div>
              <strong>Hồ sơ riêng cho tài khoản của bạn</strong>
              <p className="mt-1">
                Tài khoản mới sử dụng hồ sơ mới. Lịch sử đặt tại quầy trước đây không tự nối theo số
                điện thoại.
              </p>
            </div>
          </Alert>
        </div>
      </div>
    </div>
  );
}
