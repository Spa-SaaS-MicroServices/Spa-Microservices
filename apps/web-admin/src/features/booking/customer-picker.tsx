import { useRef, useState, type FormEvent } from 'react';
import { CircleCheck, Search, UserPlus, UserRound, Users } from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { bookingAdminApi, normalizePhone, type Customer } from './api';
import { errorText, hasCode } from './errors';
import { useIdempotencyKeys } from './idempotency';
import { EmptyBlock, ErrorBlock, FieldError, LoadingBlock, Pager } from './ui';
import { useLoad } from './use-async';

const PHONE_LIKE = /^\+?[\d\s.-]+$/;
const PAGE_SIZE = 10;

/**
 * baseline mục 9 / ADR14: chuỗi chỉ gồm số và dấu ngăn cách là SĐT chính xác (chuẩn hóa, không
 * đổi +84, không tra một phần); có chữ là tên, server chỉ tìm trên lịch của chi nhánh.
 */
export function prepareCustomerQuery(raw: string): { q: string } | { error: string } {
  const value = raw.trim();
  if (PHONE_LIKE.test(value)) {
    const phone = normalizePhone(value);
    return phone
      ? { q: phone }
      : { error: 'Số điện thoại phải có 10–11 chữ số và bắt đầu bằng 0 (không dùng +84).' };
  }
  if (value.length < 2) return { error: 'Nhập ít nhất 2 ký tự của tên hoặc số điện thoại đầy đủ.' };
  if (value.length > 120) return { error: 'Tên tối đa 120 ký tự.' };
  return { q: value };
}

export function formatPhone(phone: string): string {
  return phone.length === 10
    ? `${phone.slice(0, 4)} ${phone.slice(4, 7)} ${phone.slice(7)}`
    : `${phone.slice(0, 4)} ${phone.slice(4, 7)} ${phone.slice(7, 11)}`;
}

/** Hồ sơ hiển thị tại quầy: chỉ mã hồ sơ/tên/SĐT, không email/sức khỏe/lịch sử nơi khác. */
export function CustomerSummary({ customer }: { customer: Customer }) {
  return (
    <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
      <div>
        <dt className="text-xs text-muted-foreground">Mã hồ sơ</dt>
        <dd className="break-all font-mono font-semibold">{customer.id}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">Họ tên</dt>
        <dd className="font-semibold">{customer.fullName}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">Số điện thoại</dt>
        <dd className="font-semibold">{formatPhone(customer.phone)}</dd>
      </div>
    </dl>
  );
}

export function CustomerPicker({
  branchId,
  selected,
  onSelect,
}: {
  branchId: string;
  selected: Customer | null;
  onSelect: (customer: Customer | null) => void;
}) {
  const [notice, setNotice] = useState('');
  if (selected)
    return (
      <div className="space-y-3">
        {notice && (
          <Alert variant="success">
            <CircleCheck />
            <span>{notice}</span>
          </Alert>
        )}
        <div className="flex flex-col gap-3 rounded-[10px] border border-primary/30 bg-secondary/30 p-4 sm:flex-row sm:items-center sm:justify-between">
          <CustomerSummary customer={selected} />
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setNotice('');
              onSelect(null);
            }}
          >
            Đổi khách
          </Button>
        </div>
      </div>
    );
  return (
    <CustomerSearch
      branchId={branchId}
      onSelect={(customer, message) => {
        setNotice(message ?? '');
        onSelect(customer);
      }}
    />
  );
}

function CustomerSearch({
  branchId,
  onSelect,
}: {
  branchId: string;
  onSelect: (customer: Customer, notice?: string) => void;
}) {
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState('');
  const [query, setQuery] = useState<{ q: string; page: number } | null>(null);
  const [walkInOpen, setWalkInOpen] = useState(false);
  const { state, reload } = useLoad(
    () =>
      bookingAdminApi.searchCustomers(branchId, {
        q: query!.q,
        page: query!.page,
        pageSize: PAGE_SIZE,
      }),
    query ? `${branchId}/${query.q}/${query.page}` : null,
  );
  function submit(event: FormEvent) {
    event.preventDefault();
    const prepared = prepareCustomerQuery(input);
    if ('error' in prepared) {
      setInputError(prepared.error);
      return;
    }
    setInputError('');
    if (query?.q === prepared.q && query.page === 1) reload();
    else setQuery({ q: prepared.q, page: 1 });
  }
  const searchedPhone = query && /^0\d+$/.test(query.q) ? query.q : '';
  const searchedName = query && !searchedPhone ? query.q : '';

  if (walkInOpen)
    return (
      <WalkInForm
        branchId={branchId}
        initialName={searchedName}
        initialPhone={searchedPhone}
        onCancel={() => setWalkInOpen(false)}
        onCreated={(customer) =>
          onSelect(customer, `Đã tạo hồ sơ khách vãng lai mới mã ${customer.id}.`)
        }
      />
    );

  let results = null;
  if (state.status === 'loading') results = <LoadingBlock label="Đang tìm khách…" rows={2} />;
  else if (state.status === 'error') results = <ErrorBlock error={state.error} onRetry={reload} />;
  else if (state.status === 'ready') {
    const page = state.data;
    const phones = new Map<string, number>();
    for (const customer of page.items)
      phones.set(customer.phone, (phones.get(customer.phone) ?? 0) + 1);
    const duplicated = searchedPhone
      ? page.total > 1
      : [...phones.values()].some((count) => count > 1);
    results =
      page.items.length === 0 ? (
        <EmptyBlock
          action={
            <Button size="sm" variant="secondary" onClick={() => setWalkInOpen(true)}>
              <UserPlus /> Tạo khách vãng lai
            </Button>
          }
        >
          {searchedPhone
            ? 'Không có hồ sơ nào đúng số điện thoại này.'
            : 'Không tìm thấy khách có lịch tại chi nhánh với tên này. Thử tìm bằng số điện thoại.'}
        </EmptyBlock>
      ) : (
        <div className="space-y-2">
          {duplicated && (
            <Alert>
              <Users />
              <span>
                Có nhiều hồ sơ trùng số điện thoại. Hệ thống không tự chọn hay gộp hồ sơ — hãy hỏi
                lại khách và chọn đúng mã hồ sơ.
              </span>
            </Alert>
          )}
          <ul
            className="divide-y divide-border rounded-[10px] border border-border"
            aria-label="Kết quả tra cứu khách"
          >
            {page.items.map((customer) => (
              <li
                key={customer.id}
                className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <CustomerSummary customer={customer} />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onSelect(customer)}
                  aria-label={`Chọn khách ${customer.fullName} mã ${customer.id}`}
                >
                  <UserRound /> Chọn
                </Button>
              </li>
            ))}
          </ul>
          <Pager
            page={page.page}
            pageSize={page.pageSize}
            total={page.total}
            onPage={(next) => setQuery((current) => current && { ...current, page: next })}
          />
          <Button size="sm" variant="ghost" onClick={() => setWalkInOpen(true)}>
            <UserPlus /> Không đúng khách? Tạo khách vãng lai mới
          </Button>
        </div>
      );
  }

  return (
    <div className="space-y-4">
      <form onSubmit={submit} noValidate className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="flex-1 space-y-1.5">
          <Label htmlFor="customer-query">Tên hoặc số điện thoại khách</Label>
          <Input
            id="customer-query"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setInputError('');
              setQuery(null);
            }}
            placeholder="Ví dụ: 0901 234 567 hoặc Nguyễn An"
            autoComplete="off"
            aria-invalid={inputError ? true : undefined}
            aria-describedby={inputError ? 'customer-query-error' : 'customer-query-hint'}
          />
          {inputError ? (
            <FieldError id="customer-query-error">{inputError}</FieldError>
          ) : (
            <p id="customer-query-hint" className="text-xs text-muted-foreground">
              Tên chỉ tìm trong khách đã có lịch tại chi nhánh; số điện thoại đầy đủ tra được cả hồ
              sơ chưa từng đến.
            </p>
          )}
        </div>
        <Button type="submit" className="sm:mt-[22px]">
          <Search /> Tìm khách
        </Button>
      </form>
      {query && results}
      {!query && (
        <Button size="sm" variant="ghost" onClick={() => setWalkInOpen(true)}>
          <UserPlus /> Khách mới chưa có hồ sơ? Tạo khách vãng lai
        </Button>
      )}
    </div>
  );
}

function WalkInForm({
  branchId,
  initialName,
  initialPhone,
  onCancel,
  onCreated,
}: {
  branchId: string;
  initialName: string;
  initialPhone: string;
  onCancel: () => void;
  onCreated: (customer: Customer) => void;
}) {
  const keys = useIdempotencyKeys();
  const busy = useRef(false);
  const [fullName, setFullName] = useState(initialName);
  const [phone, setPhone] = useState(initialPhone);
  const [errors, setErrors] = useState<{ fullName?: string; phone?: string }>({});
  const [failure, setFailure] = useState('');
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current) return;
    const name = fullName.trim();
    const normalized = normalizePhone(phone);
    const next = {
      fullName:
        name.length < 1 || name.length > 120 ? 'Họ tên phải có từ 1 đến 120 ký tự.' : undefined,
      phone: normalized ? undefined : 'Số điện thoại phải có 10–11 chữ số và bắt đầu bằng 0.',
    };
    setErrors(next);
    if (next.fullName || next.phone || !normalized) return;
    busy.current = true;
    setPending(true);
    setFailure('');
    const input = { fullName: name, phone: normalized };
    try {
      const customer = await bookingAdminApi.createWalkIn(branchId, input, keys.keyFor(input));
      keys.reset();
      onCreated(customer);
    } catch (error) {
      if (hasCode(error, 'IDEMPOTENCY_CONFLICT')) keys.reset();
      setFailure(errorText(error));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <form
      onSubmit={submit}
      noValidate
      aria-busy={pending}
      aria-label="Tạo khách vãng lai"
      className="space-y-4 rounded-[10px] border border-dashed border-primary/40 bg-white p-4"
    >
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <UserPlus className="size-4 text-primary" aria-hidden /> Tạo khách vãng lai
        </h3>
        <p className="text-xs text-muted-foreground">
          Luôn tạo hồ sơ mới, không gộp với hồ sơ trùng số điện thoại. Khi khách tự đăng ký tài
          khoản sau này, lịch sử vãng lai không tự chuyển sang.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="walkin-name">Họ tên</Label>
          <Input
            id="walkin-name"
            value={fullName}
            disabled={pending}
            maxLength={120}
            onChange={(event) => setFullName(event.target.value)}
            aria-invalid={errors.fullName ? true : undefined}
            aria-describedby={errors.fullName ? 'walkin-name-error' : undefined}
          />
          <FieldError id="walkin-name-error">{errors.fullName}</FieldError>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="walkin-phone">Số điện thoại</Label>
          <Input
            id="walkin-phone"
            inputMode="tel"
            value={phone}
            disabled={pending}
            onChange={(event) => setPhone(event.target.value)}
            aria-invalid={errors.phone ? true : undefined}
            aria-describedby={errors.phone ? 'walkin-phone-error' : undefined}
          />
          <FieldError id="walkin-phone-error">{errors.phone}</FieldError>
        </div>
      </div>
      {failure && (
        <p role="alert" className="text-xs text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? 'Đang tạo…' : 'Tạo hồ sơ và chọn'}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
          Hủy
        </Button>
      </div>
    </form>
  );
}
