import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CalendarCheck,
  CircleAlert,
  CircleCheck,
  Info,
  LogIn,
  MapPin,
  Sparkles,
} from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Card, CardContent } from '../../components/ui/card';
import { Label } from '../../components/ui/label';
import { ServiceImage } from '../../components/service-image';
import { navigate, useAuth } from '../../lib/auth';
import { ApiError } from '../../lib/session';
import { cn } from '../../lib/utils';
import {
  bookingApi,
  bookingCatalogApi,
  type Appointment,
  type Hold,
  type HoldInput,
  type PublicBranch,
  type PublicService,
  type PublicTenant,
} from './api';
import { describeError, errorText, hasCode, isRetryable } from './errors';
import {
  formatDayLabel,
  formatDuration,
  formatTimeRange,
  formatVnd,
  isDateKey,
  isUuid,
  todayVn,
  vnDate,
} from './format';
import { HOLD_TTL_MS, HoldCountdown, holdDeadline, useRemaining } from './hold-countdown';
import { useIdempotencyKeys } from './idempotency';
import {
  AppLink,
  appointmentHref,
  DateStrip,
  EmptyBlock,
  ErrorBlock,
  LoadingBlock,
  PageHeading,
  SlotGrid,
  StatusBadge,
  textAreaClass,
} from './ui';
import { loadAllPages, useLoad, type LoadState } from './use-async';

export const MAX_SERVICES = 5;
export const STEPS = [
  'Chi nhánh & dịch vụ',
  'Ngày & giờ',
  'Giữ chỗ & xác nhận',
  'Kết quả',
] as const;
type Step = 1 | 2 | 3 | 4;

interface Selection {
  tenantId: string | null;
  branchId: string | null;
  serviceIds: string[];
  date: string;
  startAt: string | null;
}

/**
 * Deep link từ trang dịch vụ (catalog, Member-2) và returnTo sau đăng nhập:
 * `/booking/new?tenantId=…&branchId=…&serviceId=…` (serviceId lặp tối đa 5), thêm `date`,
 * `startAt` để quay lại đúng giờ đã chọn. Giá trị sai định dạng bị bỏ qua.
 */
export function readSelection(search: string, today: string): Selection {
  const params = new URLSearchParams(search);
  const tenantId = params.get('tenantId');
  const branchId = params.get('branchId');
  const date = params.get('date');
  const startAt = params.get('startAt');
  const serviceIds = [...new Set(params.getAll('serviceId').filter(isUuid))].slice(0, MAX_SERVICES);
  const validDate = isDateKey(date) && date >= today ? date : today;
  return {
    tenantId: isUuid(tenantId) ? tenantId : null,
    branchId: isUuid(tenantId) && isUuid(branchId) ? branchId : null,
    serviceIds: isUuid(tenantId) && isUuid(branchId) ? serviceIds : [],
    date: validDate,
    startAt:
      startAt && !Number.isNaN(Date.parse(startAt)) && vnDate(startAt) === validDate
        ? startAt
        : null,
  };
}

export function selectionUrl(selection: Selection): string {
  const params = new URLSearchParams();
  if (selection.tenantId) params.set('tenantId', selection.tenantId);
  if (selection.branchId) params.set('branchId', selection.branchId);
  for (const serviceId of selection.serviceIds) params.append('serviceId', serviceId);
  if (selection.branchId && selection.serviceIds.length) params.set('date', selection.date);
  if (selection.startAt) params.set('startAt', selection.startAt);
  const search = params.toString();
  return search ? `/booking/new?${search}` : '/booking/new';
}

/** Route công khai: guest xem chi nhánh/dịch vụ/giờ trống, đăng nhập khi giữ chỗ rồi quay lại. */
export function BookingNew() {
  const { user } = useAuth();
  return <BookingWizard key={user?.id ?? 'guest'} signedIn={user?.role === 'CUSTOMER'} />;
}

/** FR-BOOK-01 / NFR-06: khách đặt lịch trong 4 bước, P0 không cọc → CONFIRMED ngay. */
export function BookingWizard({
  signedIn,
  today = todayVn(),
}: {
  signedIn: boolean;
  today?: string;
}) {
  const [selection, setSelection] = useState(() => readSelection(location.search, today));
  const [step, setStep] = useState<Step>(() =>
    selection.tenantId && selection.branchId && selection.serviceIds.length ? 2 : 1,
  );
  const [held, setHeld] = useState<{ hold: Hold; deadline: number } | null>(null);
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [note, setNote] = useState('');
  const [slotMessage, setSlotMessage] = useState('');
  const [slotsRound, setSlotsRound] = useState(0);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const activeHold = useRef<string | null>(null);
  const mounted = useRef(false);
  const releasing = useRef<Promise<void> | null>(null);
  const holdKeys = useIdempotencyKeys();
  const holdAttempt = useRef<{ key: string; firstSentAt: number } | null>(null);
  const serverOffset = useRef<number | null>(null);
  const releaseKeys = useIdempotencyKeys();
  const heading = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  useEffect(() => {
    // URL luôn mang lựa chọn hiện tại để returnTo sau đăng nhập khôi phục đúng chỗ; đặt xong thì
    // làm sạch URL để tải lại trang không mở lại đúng giờ vừa đặt.
    if (step < 3) history.replaceState(null, '', selectionUrl(selection));
    else if (step === 4) history.replaceState(null, '', '/booking/new');
  }, [selection, step]);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    heading.current?.focus();
  }, [step]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Rời màn khi đang giữ chỗ: nhả sớm (best effort); không dựa vào unload, TTL server lo phần còn lại.
      if (activeHold.current)
        void bookingApi.releaseHold(activeHold.current, crypto.randomUUID()).catch(() => undefined);
    };
  }, []);

  function update(next: Partial<Selection>) {
    setSlotMessage('');
    if (next.tenantId !== undefined && next.tenantId !== selection.tenantId) setNote('');
    setSelection((current) => ({ ...current, ...next }));
  }

  function release(holdId: string) {
    activeHold.current = null;
    releasing.current = bookingApi
      .releaseHold(holdId, releaseKeys.keyFor({ holdId }))
      .catch(() => undefined);
  }

  /** Quay lại bước chọn giờ: nhả hold (nếu còn) và tải lại slot, giữ nguyên dịch vụ/ngày. */
  function backToSlots(message = '', releaseHold = true) {
    if (held && releaseHold && activeHold.current) release(held.hold.id);
    activeHold.current = null;
    setHeld(null);
    setSelection((current) => ({ ...current, startAt: null }));
    setSlotMessage(message);
    setSlotsRound((value) => value + 1);
    setStep(2);
  }

  const items = selection.serviceIds.map((serviceId) => ({ serviceId }));

  async function placeHold() {
    const { tenantId, branchId, startAt, date } = selection;
    if (!tenantId || !branchId || !startAt || busy.current) return;
    if (!signedIn) {
      navigate(`/login?returnTo=${encodeURIComponent(selectionUrl(selection))}`);
      return;
    }
    const input: HoldInput = { tenantId, branchId, date, startAt, items };
    const key = holdKeys.keyFor(input);
    const attempt = holdAttempt.current;
    const retry = attempt?.key === key;
    const firstSentAt = retry ? attempt.firstSentAt : Date.now();
    holdAttempt.current = { key, firstSentAt };
    busy.current = true;
    setPending(true);
    setSlotMessage('');
    try {
      const hold = await bookingApi.createHold(input, key);
      if (!mounted.current) {
        release(hold.id);
        return;
      }
      // Hold mới cho lần sau dù cùng giờ: không nhận lại phản hồi của hold đã nhả.
      holdKeys.reset();
      activeHold.current = hold.id;
      const receivedAt = Date.now();
      if (!retry) {
        // Hold mới được tạo giữa lúc gửi và nhận. Dùng mốc gửi để ước lượng bảo thủ độ lệch giờ.
        serverOffset.current = Date.parse(hold.expiresAt) - HOLD_TTL_MS - firstSentAt;
      }
      const serverNow =
        serverOffset.current === null ? undefined : receivedAt + serverOffset.current;
      setHeld({ hold, deadline: holdDeadline(hold.expiresAt, firstSentAt, receivedAt, serverNow) });
      setStep(3);
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiError && error.status === 401) {
        navigate(`/login?returnTo=${encodeURIComponent(selectionUrl(selection))}`);
        return;
      }
      if (hasCode(error, 'SLOT_TAKEN', 'PLANNING_DAY_NOT_PUBLISHED')) {
        // 409 giữ lựa chọn dịch vụ/ngày, bỏ giờ vừa mất và tải lại slot.
        setSelection((current) => ({ ...current, startAt: null }));
        setSlotsRound((value) => value + 1);
      }
      if (hasCode(error, 'IDEMPOTENCY_CONFLICT')) holdKeys.reset();
      setSlotMessage(errorText(error));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  let content: ReactNode;
  if (step === 1)
    content = <ChooseServices selection={selection} onChange={update} onNext={() => setStep(2)} />;
  else if (step === 2 && selection.tenantId && selection.branchId)
    content = (
      <ChooseSlot
        tenantId={selection.tenantId}
        branchId={selection.branchId}
        items={items}
        date={selection.date}
        startAt={selection.startAt}
        today={today}
        round={slotsRound}
        releasing={releasing.current}
        message={slotMessage}
        signedIn={signedIn}
        pending={pending}
        onDate={(date) => update({ date, startAt: null })}
        onSlot={(startAt) => update({ startAt })}
        onBack={() => setStep(1)}
        onHold={placeHold}
      />
    );
  else if (step === 3 && held)
    content = (
      <ConfirmHold
        key={held.hold.id}
        hold={held.hold}
        deadline={held.deadline}
        note={note}
        onNote={setNote}
        onBack={() => backToSlots()}
        onExpired={() => backToSlots('Thời gian giữ chỗ đã hết. Vui lòng chọn lại giờ.')}
        onConflict={(message, holdStillActive) => backToSlots(message, holdStillActive)}
        onBooked={(booked) => {
          activeHold.current = null;
          setAppointment(booked);
          setStep(4);
        }}
      />
    );
  else if (step === 4 && appointment) content = <BookingResult appointment={appointment} />;
  else content = null;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeading
        title="Đặt lịch hẹn"
        description="Chọn dịch vụ và giờ phù hợp; spa sẽ sắp xếp KTV và phòng cho bạn."
      />
      <Stepper step={step} />
      <h2 ref={heading} tabIndex={-1} className="sr-only">
        Bước {step}: {STEPS[step - 1]}
      </h2>
      {content}
    </div>
  );
}

function Stepper({ step }: { step: Step }) {
  return (
    <ol aria-label="Các bước đặt lịch" className="grid grid-cols-4 gap-2">
      {STEPS.map((label, index) => {
        const number = (index + 1) as Step;
        const state = number < step ? 'done' : number === step ? 'current' : 'todo';
        return (
          <li
            key={label}
            aria-current={state === 'current' ? 'step' : undefined}
            className="flex flex-col items-center gap-1 text-center"
          >
            <span
              className={cn(
                'flex size-8 items-center justify-center rounded-full text-sm font-semibold',
                state === 'todo'
                  ? 'bg-muted text-muted-foreground'
                  : 'bg-primary text-primary-foreground',
                state === 'current' && 'ring-4 ring-secondary',
              )}
            >
              {state === 'done' ? <CircleCheck className="size-4" aria-hidden /> : number}
            </span>
            <span
              className={cn(
                'text-[11px] leading-tight sm:text-xs',
                state === 'current' ? 'font-semibold text-foreground' : 'text-muted-foreground',
              )}
            >
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function ChooseServices({
  selection,
  onChange,
  onNext,
}: {
  selection: Selection;
  onChange: (next: Partial<Selection>) => void;
  onNext: () => void;
}) {
  const { tenantId, branchId, serviceIds } = selection;
  const tenants = useLoad(() => loadAllPages((page) => bookingCatalogApi.tenants(page)), 'tenants');
  const branches = useLoad(
    () => loadAllPages((page) => bookingCatalogApi.branches(tenantId!, page)),
    tenantId ? `branches/${tenantId}` : null,
  );
  const services = useLoad(
    () => loadAllPages((page) => bookingCatalogApi.services(tenantId!, branchId!, page)),
    tenantId && branchId ? `services/${tenantId}/${branchId}` : null,
  );
  const activeBranches = useMemo(
    () =>
      branches.state.status === 'ready' ? branches.state.data.items.filter((b) => b.isActive) : [],
    [branches.state],
  );
  useEffect(() => {
    if (!branchId && activeBranches.length === 1)
      onChange({ branchId: activeBranches[0].id, serviceIds: [] });
  }, [activeBranches, branchId]);
  const activeServices = useMemo(
    () =>
      services.state.status === 'ready' ? services.state.data.items.filter((s) => s.isActive) : [],
    [services.state],
  );
  useEffect(() => {
    // Deep link có thể mang serviceId không còn bán tại chi nhánh: bỏ khỏi lựa chọn.
    if (services.state.status !== 'ready') return;
    const known = new Set(activeServices.map((service) => service.id));
    const valid = serviceIds.filter((id) => known.has(id));
    if (valid.length !== serviceIds.length) onChange({ serviceIds: valid });
  }, [activeServices]);
  const tenant =
    tenants.state.status === 'ready'
      ? tenants.state.data.items.find((t) => t.id === tenantId)
      : undefined;
  const suspended = tenant?.status === 'SUSPENDED';

  return (
    <Card>
      <CardContent className="space-y-6 pt-6">
        <Section title="Spa">
          {tenantId ? (
            <div className="flex items-center justify-between gap-3 rounded-[10px] border border-primary/30 bg-secondary/30 px-4 py-3">
              <span className="font-semibold">{tenant?.name ?? 'Spa đã chọn'}</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  onChange({ tenantId: null, branchId: null, serviceIds: [], startAt: null })
                }
              >
                Đổi spa
              </Button>
            </div>
          ) : (
            <TenantChoice
              state={tenants.state}
              onRetry={tenants.reload}
              onPick={(id) =>
                onChange({ tenantId: id, branchId: null, serviceIds: [], startAt: null })
              }
            />
          )}
          {suspended && (
            <Alert variant="destructive">
              <CircleAlert />
              <span>
                Spa đang tạm ngừng nhận lịch mới. Bạn vẫn xem được lịch cũ trong “Lịch hẹn của tôi”.
              </span>
            </Alert>
          )}
        </Section>
        {tenantId && (
          <Section title="Chi nhánh">
            {branches.state.status === 'loading' || branches.state.status === 'idle' ? (
              <LoadingBlock label="Đang tải chi nhánh…" rows={2} />
            ) : branches.state.status === 'error' ? (
              <ErrorBlock error={branches.state.error} onRetry={branches.reload} />
            ) : activeBranches.length === 0 ? (
              <EmptyBlock>Spa chưa có chi nhánh nhận lịch.</EmptyBlock>
            ) : (
              <BranchChoice
                branches={activeBranches}
                selected={branchId}
                onPick={(id) =>
                  onChange({
                    branchId: id,
                    serviceIds: id === branchId ? serviceIds : [],
                    startAt: null,
                  })
                }
              />
            )}
          </Section>
        )}
        {tenantId && branchId && (
          <Section title={`Dịch vụ (1–${MAX_SERVICES}, thực hiện nối tiếp theo thứ tự chọn)`}>
            {services.state.status === 'loading' || services.state.status === 'idle' ? (
              <LoadingBlock label="Đang tải dịch vụ…" rows={3} />
            ) : services.state.status === 'error' ? (
              <ErrorBlock error={services.state.error} onRetry={services.reload} />
            ) : (
              <ServiceChoice
                services={activeServices}
                selected={serviceIds}
                onChange={(ids) => onChange({ serviceIds: ids, startAt: null })}
              />
            )}
          </Section>
        )}
        <div className="flex justify-end">
          <Button
            disabled={!tenantId || !branchId || serviceIds.length === 0 || suspended}
            onClick={onNext}
          >
            Chọn ngày giờ <ArrowRight />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function TenantChoice({
  state,
  onRetry,
  onPick,
}: {
  state: LoadState<{ items: PublicTenant[] }>;
  onRetry: () => void;
  onPick: (tenantId: string) => void;
}) {
  if (state.status === 'loading' || state.status === 'idle')
    return <LoadingBlock label="Đang tải danh sách spa…" rows={2} />;
  if (state.status === 'error') return <ErrorBlock error={state.error} onRetry={onRetry} />;
  if (state.data.items.length === 0)
    return <EmptyBlock>Chưa có spa nào nhận lịch trực tuyến.</EmptyBlock>;
  return (
    <ul className="grid gap-2 sm:grid-cols-2" aria-label="Danh sách spa">
      {state.data.items.map((tenant) => (
        <li key={tenant.id}>
          <button
            type="button"
            disabled={tenant.status === 'SUSPENDED'}
            onClick={() => onPick(tenant.id)}
            className="flex w-full flex-col items-start rounded-[10px] border border-border bg-white px-4 py-3 text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="font-semibold">{tenant.name}</span>
            {tenant.status === 'SUSPENDED' && (
              <span className="text-xs text-muted-foreground">Tạm ngừng nhận lịch</span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

function BranchChoice({
  branches,
  selected,
  onPick,
}: {
  branches: PublicBranch[];
  selected: string | null;
  onPick: (branchId: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Chi nhánh" className="grid gap-2 sm:grid-cols-2">
      {branches.map((branch) => {
        const checked = branch.id === selected;
        return (
          <label
            key={branch.id}
            className={cn(
              'flex cursor-pointer items-start gap-3 rounded-[10px] border p-3 transition-colors',
              checked
                ? 'border-primary bg-secondary/40'
                : 'border-border bg-white hover:border-primary/60',
            )}
          >
            <input
              type="radio"
              name="booking-branch"
              className="mt-1 size-4 accent-[var(--color-primary)]"
              checked={checked}
              onChange={() => onPick(branch.id)}
            />
            <span>
              <span className="block font-medium">{branch.name}</span>
              <span className="flex items-start gap-1 text-xs text-muted-foreground">
                <MapPin className="mt-0.5 size-3 shrink-0" aria-hidden /> {branch.address}
              </span>
            </span>
          </label>
        );
      })}
    </div>
  );
}

function ServiceChoice({
  services,
  selected,
  onChange,
}: {
  services: PublicService[];
  selected: string[];
  onChange: (serviceIds: string[]) => void;
}) {
  if (services.length === 0) return <EmptyBlock>Chi nhánh chưa có dịch vụ đang bán.</EmptyBlock>;
  const full = selected.length >= MAX_SERVICES;
  const valid = selected;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground" aria-live="polite">
        Đã chọn {valid.length}/{MAX_SERVICES} dịch vụ
      </p>
      <ul className="grid gap-2" aria-label="Dịch vụ">
        {services.map((service) => {
          const order = valid.indexOf(service.id);
          const checked = order !== -1;
          return (
            <li key={service.id}>
              <label
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-[10px] border p-3 transition-colors',
                  checked
                    ? 'border-primary bg-secondary/40'
                    : 'border-border bg-white hover:border-primary/60',
                  !checked && full && 'cursor-not-allowed opacity-60',
                )}
              >
                <input
                  type="checkbox"
                  className="mt-1 size-4 accent-[var(--color-primary)]"
                  checked={checked}
                  disabled={!checked && full}
                  onChange={() =>
                    onChange(
                      checked ? valid.filter((id) => id !== service.id) : [...valid, service.id],
                    )
                  }
                />
                <ServiceImage
                  name={service.name}
                  imageUrl={service.imageUrl}
                  className="service-photo--thumb"
                />
                <span className="flex-1">
                  <span className="flex flex-wrap items-center gap-2 font-medium">
                    <Sparkles className="size-3.5 text-primary" aria-hidden />
                    {service.name}
                    {checked && (
                      <span className="rounded-full bg-primary px-2 text-[11px] text-primary-foreground">
                        Thứ tự {order + 1}
                      </span>
                    )}
                  </span>
                  {service.description && (
                    <span className="block text-xs text-muted-foreground">
                      {service.description}
                    </span>
                  )}
                  <span className="block text-xs text-muted-foreground">
                    {formatDuration(service.durationMinutes)} · {formatVnd(service.basePrice)}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {full && (
        <p className="text-xs text-muted-foreground">Mỗi lượt hẹn tối đa {MAX_SERVICES} dịch vụ.</p>
      )}
    </div>
  );
}

function ChooseSlot({
  tenantId,
  branchId,
  items,
  date,
  startAt,
  today,
  round,
  releasing,
  message,
  signedIn,
  pending,
  onDate,
  onSlot,
  onBack,
  onHold,
}: {
  tenantId: string;
  branchId: string;
  items: { serviceId: string }[];
  date: string;
  startAt: string | null;
  today: string;
  round: number;
  releasing: Promise<void> | null;
  message: string;
  signedIn: boolean;
  pending: boolean;
  onDate: (date: string) => void;
  onSlot: (startAt: string) => void;
  onBack: () => void;
  onHold: () => void;
}) {
  const slots = useLoad(
    async () => {
      // Đọc lại sau khi server nhả hold cũ để có thể chọn lại cùng giờ.
      if (releasing) await releasing;
      return bookingApi.availableSlots(tenantId, branchId, date, items);
    },
    `${tenantId}/${branchId}/${date}/${JSON.stringify(items)}/${round}`,
  );
  const selectedAvailable =
    slots.state.status === 'ready' &&
    slots.state.data.items.some((slot) => slot.startAt === startAt);
  let body: ReactNode;
  if (slots.state.status === 'loading' || slots.state.status === 'idle')
    body = <LoadingBlock label="Đang tìm giờ trống…" rows={2} />;
  else if (slots.state.status === 'error')
    body = hasCode(slots.state.error, 'PLANNING_DAY_NOT_PUBLISHED') ? (
      <Alert>
        <Info />
        <span>{describeError(slots.state.error).message}</span>
      </Alert>
    ) : (
      <ErrorBlock error={slots.state.error} onRetry={slots.reload} />
    );
  else if (slots.state.data.items.length === 0)
    body = (
      <EmptyBlock>Không còn giờ trống trong {formatDayLabel(date)}. Hãy chọn ngày khác.</EmptyBlock>
    );
  else
    body = (
      <SlotGrid
        slots={slots.state.data.items}
        selected={startAt}
        onSelect={onSlot}
        disabled={pending}
      />
    );
  return (
    <Card>
      <CardContent className="space-y-6 pt-6">
        <Section title="Ngày">
          <DateStrip
            id="booking-date"
            value={date}
            min={today}
            onChange={onDate}
            disabled={pending}
          />
        </Section>
        <Section title="Giờ bắt đầu">{body}</Section>
        {startAt && slots.state.status === 'ready' && !selectedAvailable && (
          <Alert>
            <Info />
            <span>Giờ đã chọn hiện không còn trống. Vui lòng chọn giờ khác.</span>
          </Alert>
        )}
        {message && (
          <Alert variant="destructive">
            <CircleAlert />
            <span>{message}</span>
          </Alert>
        )}
        {!signedIn && (
          <Alert>
            <LogIn />
            <span>
              Bạn cần đăng nhập để giữ chỗ. Sau khi đăng nhập, bạn quay lại đúng lựa chọn này.
            </span>
          </Alert>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          <Button variant="ghost" onClick={onBack} disabled={pending}>
            <ArrowLeft /> Đổi dịch vụ
          </Button>
          <Button onClick={onHold} disabled={!selectedAvailable || pending}>
            {signedIn ? <CalendarCheck /> : <LogIn />}
            {pending ? 'Đang giữ chỗ…' : signedIn ? 'Giữ chỗ' : 'Đăng nhập để giữ chỗ'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function ConfirmHold({
  hold,
  deadline,
  note,
  onNote,
  onBack,
  onExpired,
  onConflict,
  onBooked,
}: {
  hold: Hold;
  deadline: number;
  note: string;
  onNote: (note: string) => void;
  onBack: () => void;
  onExpired: () => void;
  /** Khi phương án giữ chỗ không còn khả dụng, nhả hold còn hiệu lực trước khi tải lại giờ. */
  onConflict: (message: string, holdStillActive: boolean) => void;
  onBooked: (appointment: Appointment) => void;
}) {
  const remaining = useRemaining(deadline);
  const [failure, setFailure] = useState('');
  const [unresolved, setUnresolved] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const keys = useIdempotencyKeys();
  const expired = remaining <= 0;

  async function confirm() {
    if (busy.current || (Date.now() >= deadline && !unresolved)) return;
    const body = note.trim() ? { holdId: hold.id, note: note.trim() } : { holdId: hold.id };
    busy.current = true;
    setPending(true);
    setFailure('');
    try {
      const appointment = await bookingApi.bookHold(body, keys.keyFor(body));
      keys.reset();
      onBooked(appointment);
    } catch (error) {
      setUnresolved(isRetryable(error));
      if (hasCode(error, 'NOT_FOUND'))
        onConflict(
          'Không còn tìm thấy chỗ đã giữ (có thể đã hết hạn). Vui lòng chọn lại giờ.',
          false,
        );
      else if (hasCode(error, 'SLOT_HOLD_EXPIRED', 'SLOT_TAKEN', 'PLANNING_DAY_NOT_PUBLISHED'))
        onConflict(errorText(error), !hasCode(error, 'SLOT_HOLD_EXPIRED'));
      else {
        if (hasCode(error, 'IDEMPOTENCY_CONFLICT')) keys.reset();
        setFailure(errorText(error));
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <Card>
      <CardContent className="space-y-5 pt-6">
        <HoldCountdown remaining={remaining} />
        <div className="space-y-1">
          <p className="font-heading text-lg font-semibold">
            {formatDayLabel(vnDate(hold.startAt))}
          </p>
          <p className="text-sm text-muted-foreground">
            {formatTimeRange(hold.startAt, hold.endAt)}
          </p>
        </div>
        <ul
          className="divide-y divide-border rounded-[10px] border border-border"
          aria-label="Dịch vụ đã giữ"
        >
          {hold.items.map((item) => (
            <li
              key={item.id}
              className="flex flex-col gap-1 p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <p className="font-medium">{item.serviceName}</p>
                <p className="text-xs text-muted-foreground">
                  {formatTimeRange(item.startAt, item.endAt)} · {item.staffName}
                </p>
              </div>
              <span className="text-sm font-semibold">{formatVnd(item.unitPrice)}</span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          Giá từng dịch vụ đã được giữ theo lịch công bố của ngày; hóa đơn (kèm VAT) do spa lập khi
          hoàn tất. Không cần đặt cọc.
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="booking-note">Ghi chú cho spa (không bắt buộc)</Label>
          <textarea
            id="booking-note"
            rows={3}
            maxLength={1000}
            value={note}
            onChange={(event) => onNote(event.target.value)}
            className={textAreaClass}
            disabled={expired || pending || unresolved}
          />
        </div>
        {failure && (
          <Alert variant="destructive">
            <CircleAlert />
            <span>{failure}</span>
          </Alert>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          {unresolved ? (
            <Button variant="ghost" asChild>
              <AppLink href="/booking/appointments">Kiểm tra lịch hẹn của tôi</AppLink>
            </Button>
          ) : (
            <Button variant="ghost" onClick={expired ? onExpired : onBack} disabled={pending}>
              <ArrowLeft /> {expired ? 'Chọn lại giờ' : 'Quay lại chọn giờ'}
            </Button>
          )}
          <Button onClick={confirm} disabled={pending || (expired && !unresolved)}>
            <CalendarCheck />{' '}
            {pending ? 'Đang xác nhận…' : unresolved ? 'Thử lại xác nhận' : 'Xác nhận đặt lịch'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function BookingResult({ appointment }: { appointment: Appointment }) {
  return (
    <Card>
      <CardContent className="space-y-5 pt-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <CircleCheck className="size-10 text-primary" aria-hidden />
          <p className="font-heading text-xl font-semibold">Đặt lịch thành công</p>
          <p className="text-sm text-muted-foreground">
            Mã lịch hẹn <span className="font-semibold text-foreground">{appointment.code}</span>
          </p>
          <StatusBadge status={appointment.status} />
        </div>
        <div className="rounded-[10px] bg-muted/40 p-4 text-sm">
          <p className="font-semibold">
            {formatDayLabel(vnDate(appointment.startAt))} ·{' '}
            {formatTimeRange(appointment.startAt, appointment.endAt)}
          </p>
          <ul className="mt-2 space-y-1">
            {appointment.items.map((item) => (
              <li key={item.id}>
                {item.serviceName} — {item.staffName}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-muted-foreground">
          Nếu hồ sơ của bạn có email, spa sẽ gửi email xác nhận và nhắc lịch trước giờ hẹn.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          <Button asChild>
            <AppLink href={appointmentHref(appointment.id)}>Xem chi tiết lịch hẹn</AppLink>
          </Button>
          <Button variant="outline" asChild>
            <AppLink href="/booking/appointments">Lịch hẹn của tôi</AppLink>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
