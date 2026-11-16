export type FieldErrors = Record<string, string>;
export function validateAuthForm(
  form: HTMLFormElement,
  mode: 'login' | 'register' | 'profile',
): FieldErrors {
  const data = new FormData(form);
  const value = (key: string) => String(data.get(key) ?? '');
  const errors: FieldErrors = {};
  if (mode !== 'profile') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value('email')))
      errors.email = 'Vui lòng nhập địa chỉ email hợp lệ.';
    if (value('password').length < 8 || value('password').length > 128)
      errors.password = 'Mật khẩu cần từ 8 đến 128 ký tự.';
  }
  if (mode !== 'login') {
    if (!value('fullName').trim() || value('fullName').trim().length > 120)
      errors.fullName = 'Họ và tên cần từ 1 đến 120 ký tự.';
    if (!/^0\d{9,10}$/.test(value('phone')))
      errors.phone = 'Số điện thoại cần bắt đầu bằng 0 và có 10–11 chữ số.';
  }
  const first = Object.keys(errors)[0];
  if (first) (form.elements.namedItem(first) as HTMLElement | null)?.focus();
  return errors;
}
