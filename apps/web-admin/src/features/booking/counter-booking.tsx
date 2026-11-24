import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CalendarCheck,
  CircleAlert,
  Clock,
  Info,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { navigate } from '../../lib/auth';
import { cn } from '../../lib/utils';
import {
  bookingAdminApi,
  counterReferenceApi,
  type CatalogService,
  type Customer,
  type ReservationInput,
} from './api';
import { CustomerPicker, CustomerSummary } from './customer-picker';
import { describeError, errorText, hasCode, isConflict } from './errors';
import {
  formatClock,
  formatDayLabel,
  formatDuration,
  formatVnd,
  isDateKey,
  todayVn,
} from './format';
import { useIdempotencyKeys } from './idempotency';
import {
  appointmentHref,
  DateStrip,
  EmptyBlock,
  ErrorBlock,
  LoadingBlock,
  PageHeading,
  SelectField,
  SlotGrid,
  textAreaClass,
} from './ui';
import { loadAllPages, useLoad, type LoadState } from './use-async';

export const MAX_SERVICES = 5;
interface Selection {
  serviceId: string;
  staffId: string | null;
}

function initialDate(today: string) {
  const date = new URLSearchParams(location.search).get('date');
  return isDateKey(date) && date >= today ? date : today;
}

function Step({
  index,
  title,
  description,
  done,
  children,
}: {
  index: number;
  title: string;
  description?: string;
  done?: boolean;
  children: ReactNode;
}) {
  return (
    <Card aria-labelledby={`counter-step-${index}`}>
      <CardHeader className="pb-4">
        <CardTitle id={`counter-step-${index}`} className="flex items-center gap-3 text-lg">
          <span
            className={cn(
              'flex size-7 items-center justify-center rounded-full text-sm',
              done
                ? 'bg-primary text-primary-foreground'
                : 'bg-secondary text-secondary-foreground',
            )}
            aria-hidden
          >
            {index}
          </span>
          {title}
        </CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** FR-BOOK-03 / BR10: lễ tân đặt hộ khách (kể cả vãng lai), lịch CONFIRMED ngay. */
export function CounterBooking({
  tenantId,
  branchId,
  today = todayVn(),
}: {
  tenantId: string;
  branchId: string;
  today?: string;
}) {
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [selections, setSelections] = useState<Selection[]>([]);
  const [date, setDate] = useState(() => initialDate(today));
  const [startAt, setStartAt] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const keys = useIdempotencyKeys();

  const services = useLoad(
    () => loadAllPages((page) => counterReferenceApi.services(branchId, page)),
    `services/${branchId}`,
  );
  const staff = useLoad(
    () => loadAllPages((page) => counterReferenceApi.staff(branchId, page)),
    `staff/${branchId}`,
  );
  const activeServices = useMemo(
    () =>
      services.state.status === 'ready' ? services.state.data.items.filter((s) => s.isActive) : [],
    [services.state],
  );
  const activeStaff = useMemo(
    () => (staff.state.status === 'ready' ? staff.state.data.items.filter((s) => s.isActive) : []),
    [staff.state],
  );
  const serviceById = useMemo(
    () => new Map(activeServices.map((s) => [s.id, s])),
    [activeServices],
  );
  const staffById = useMemo(() => new Map(activeStaff.map((s) => [s.id, s])), [activeStaff]);

  const items = selections.map((s) =>
    s.staffId ? { serviceId: s.serviceId, staffId: s.staffId } : { serviceId: s.serviceId },
  );
  const slotKey = items.length ? `${date}|${JSON.stringify(items)}` : null;
  const slots = useLoad(
    () => bookingAdminApi.availableSlots(tenantId, branchId, date, items),
    slotKey,
  );
  useEffect(() => {
    // Đổi dịch vụ/KTV/ngày thì giờ đã chọn không còn chắc hợp lệ.
    setStartAt(null);
  }, [slotKey]);

  function toggleService(serviceId: string) {
    setSubmitError('');
    setSelections((current) =>
      current.some((s) => s.serviceId === serviceId)
        ? current.filter((s) => s.serviceId !== serviceId)
        : current.length >= MAX_SERVICES
          ? current
          : [...current, { serviceId, staffId: null }],
    );
  }
  function move(index: number, delta: number) {
    setSelections((current) => {
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item);
      return next;
    });
  }
  function setStaff(index: number, staffId: string) {
    setSelections((current) =>
      current.map((s, i) => (i === index ? { ...s, staffId: staffId || null } : s)),
    );
  }

  const ready = customer && items.length > 0 && startAt;
  async function submit() {
    if (!ready || busy.current) return;
    const payload: ReservationInput = {
      customerId: customer.id,
      // ADR14: SĐT chính xác của chính hồ sơ đã chọn để booking xác minh với identity.
      customerPhone: customer.phone,
      date,
      startAt,
      items,
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    busy.current = true;
    setPending(true);
    setSubmitError('');
    try {
      const appointment = await bookingAdminApi.book(branchId, payload, keys.keyFor(payload));
      keys.reset();
      navigate(`${appointmentHref(appointment.id)}?created=1`);
    } catch (error) {
      if (hasCode(error, 'IDEMPOTENCY_CONFLICT')) {
        keys.reset();
      } else if (isConflict(error) && !hasCode(error, 'REQUEST_IN_PROGRESS')) {
        setStartAt(null);
        slots.reload();
      }
      setSubmitError(
        hasCode(error, 'NOT_FOUND')
          ? 'Không xác minh được hồ sơ khách trong phạm vi chi nhánh. Hãy tra cứu lại bằng số điện thoại rồi chọn đúng hồ sơ.'
          : errorText(error),
      );
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <fieldset
      disabled={pending}
      aria-busy={pending}
      aria-label="Đặt lịch tại quầy"
      className="min-w-0 space-y-6"
    >
      <PageHeading
        title="Đặt lịch cho khách"
        description="Lịch do lễ tân đặt được xác nhận ngay. Hệ thống chỉ hiển thị giờ còn đủ KTV và tài nguyên."
      />
      <Step index={1} title="Khách hàng" done={Boolean(customer)}>
        <CustomerPicker branchId={branchId} selected={customer} onSelect={setCustomer} />
      </Step>

      <Step
        index={2}
        title="Dịch vụ và KTV"
        description={`Chọn 1–${MAX_SERVICES} dịch vụ khác nhau, thực hiện nối tiếp theo thứ tự bên dưới.`}
        done={items.length > 0}
      >
        <ServicePicker
          state={services.state}
          onRetry={services.reload}
          services={activeServices}
          selections={selections}
          onToggle={toggleService}
        />
        {selections.length > 0 && (
          <ol className="mt-5 space-y-2" aria-label="Thứ tự dịch vụ đã chọn">
            {selections.map((selection, index) => {
              const service = serviceById.get(selection.serviceId);
              const eligible = activeStaff.filter((s) =>
                s.serviceIds.includes(selection.serviceId),
              );
              return (
                <li
                  key={selection.serviceId}
                  className="flex flex-col gap-3 rounded-[10px] border border-border bg-muted/30 p-3 md:flex-row md:items-center"
                >
                  <div className="flex flex-1 items-center gap-3">
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                      {index + 1}
                    </span>
                    <div>
                      <p className="font-medium">{service?.name ?? 'Dịch vụ'}</p>
                      {service && (
                        <p className="text-xs text-muted-foreground">
                          {formatDuration(service.durationMinutes)} · Giá niêm yết{' '}
                          {formatVnd(service.basePrice)}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="sr-only" htmlFor={`staff-${selection.serviceId}`}>
                      KTV cho {service?.name ?? 'dịch vụ'}
                    </label>
                    <SelectField
                      id={`staff-${selection.serviceId}`}
                      value={selection.staffId ?? ''}
                      onChange={(event) => setStaff(index, event.target.value)}
                      className="min-w-0 sm:w-auto"
                    >
                      <option value="">Để hệ thống chọn KTV</option>
                      {eligible.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullName}
                        </option>
                      ))}
                    </SelectField>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9"
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                      aria-label={`Đưa ${service?.name ?? 'dịch vụ'} lên trước`}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9"
                      disabled={index === selections.length - 1}
                      onClick={() => move(index, 1)}
                      aria-label={`Đưa ${service?.name ?? 'dịch vụ'} xuống sau`}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9"
                      onClick={() => toggleService(selection.serviceId)}
                      aria-label={`Bỏ ${service?.name ?? 'dịch vụ'}`}
                    >
                      <X />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {staff.state.status === 'error' && (
          <div className="mt-4 space-y-2">
            <Alert>
              <Info />
              <span>
                Chưa tải được danh sách KTV ({describeError(staff.state.error).message}). Bạn vẫn có
                thể đặt lịch, hệ thống sẽ tự xếp KTV phù hợp.
              </span>
            </Alert>
            <Button variant="outline" size="sm" onClick={staff.reload}>
              Tải lại danh sách KTV
            </Button>
          </div>
        )}
      </Step>

      <Step index={3} title="Ngày và giờ" done={Boolean(startAt)}>
        <div className="space-y-5">
          <DateStrip id="counter-date" value={date} min={today} onChange={setDate} />
          {!slotKey ? (
            <p className="text-sm text-muted-foreground">Chọn dịch vụ để xem giờ còn trống.</p>
          ) : slots.state.status === 'loading' || slots.state.status === 'idle' ? (
            <LoadingBlock label="Đang tìm giờ trống…" rows={2} />
          ) : slots.state.status === 'error' ? (
            hasCode(slots.state.error, 'PLANNING_DAY_NOT_PUBLISHED') ? (
              <Alert>
                <Info />
                <span>{describeError(slots.state.error).message}</span>
              </Alert>
            ) : (
              <ErrorBlock error={slots.state.error} onRetry={slots.reload} />
            )
          ) : slots.state.data.items.length === 0 ? (
            <EmptyBlock>
              Không còn giờ trống trong {formatDayLabel(date)}. Hãy chọn ngày khác hoặc đổi KTV.
            </EmptyBlock>
          ) : (
            <SlotGrid
              slots={slots.state.data.items}
              selected={startAt}
              onSelect={(value) => {
                setSubmitError('');
                setStartAt(value);
              }}
            />
          )}
        </div>
      </Step>

      <Step index={4} title="Xác nhận" done={false}>
        <div className="space-y-4">
          {ready ? (
            <div className="space-y-3 rounded-[10px] bg-muted/40 p-4 text-sm">
              <CustomerSummary customer={customer} />
              <p className="flex items-center gap-2 font-medium">
                <Clock className="size-4 text-primary" aria-hidden />
                {formatDayLabel(date)} · bắt đầu {formatClock(startAt)}
              </p>
              <ul className="space-y-1">
                {selections.map((selection, index) => (
                  <li key={selection.serviceId}>
                    {index + 1}. {serviceById.get(selection.serviceId)?.name ?? 'Dịch vụ'} —{' '}
                    {selection.staffId
                      ? (staffById.get(selection.staffId)?.fullName ?? 'KTV đã chọn')
                      : 'hệ thống chọn KTV'}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Cần chọn khách, ít nhất một dịch vụ và giờ bắt đầu trước khi đặt lịch.
            </p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="counter-note">Ghi chú (không bắt buộc)</Label>
            <textarea
              id="counter-note"
              value={note}
              maxLength={1000}
              rows={3}
              onChange={(event) => setNote(event.target.value)}
              className={textAreaClass}
              placeholder="Ví dụ: khách muốn phòng yên tĩnh"
            />
          </div>
          {submitError && (
            <Alert variant="destructive">
              <CircleAlert />
              <span>{submitError}</span>
            </Alert>
          )}
          <Button onClick={submit} disabled={!ready || pending} className="w-full sm:w-auto">
            <CalendarCheck /> {pending ? 'Đang đặt lịch…' : 'Đặt lịch cho khách'}
          </Button>
        </div>
      </Step>
    </fieldset>
  );
}

function ServicePicker({
  state,
  onRetry,
  services,
  selections,
  onToggle,
}: {
  state: LoadState<{ items: CatalogService[] }>;
  onRetry: () => void;
  services: CatalogService[];
  selections: Selection[];
  onToggle: (serviceId: string) => void;
}) {
  const [filter, setFilter] = useState('');
  if (state.status === 'loading' || state.status === 'idle')
    return <LoadingBlock label="Đang tải dịch vụ…" rows={3} />;
  if (state.status === 'error') return <ErrorBlock error={state.error} onRetry={onRetry} />;
  if (services.length === 0)
    return <EmptyBlock>Chi nhánh chưa có dịch vụ đang hoạt động.</EmptyBlock>;
  const keyword = filter.trim().toLocaleLowerCase('vi');
  const shown = keyword
    ? services.filter((s) => s.name.toLocaleLowerCase('vi').includes(keyword))
    : services;
  const full = selections.length >= MAX_SERVICES;
  return (
    <div className="space-y-3">
      <div className="relative">
        <Search
          className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <label htmlFor="service-filter" className="sr-only">
          Lọc dịch vụ
        </label>
        <Input
          id="service-filter"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Lọc theo tên dịch vụ"
          className="h-10 pl-9"
        />
      </div>
      {full && (
        <p className="text-xs text-muted-foreground">
          Đã chọn tối đa {MAX_SERVICES} dịch vụ cho một lượt hẹn.
        </p>
      )}
      <ul className="grid gap-2 sm:grid-cols-2" aria-label="Dịch vụ của chi nhánh">
        {shown.map((service) => {
          const order = selections.findIndex((s) => s.serviceId === service.id);
          const checked = order !== -1;
          return (
            <li key={service.id}>
              <label
                className={cn(
                  'flex h-full cursor-pointer items-start gap-3 rounded-[10px] border p-3 transition-colors',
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
                  onChange={() => onToggle(service.id)}
                />
                <span className="flex-1">
                  <span className="flex items-center gap-2 font-medium">
                    <Sparkles className="size-3.5 text-primary" aria-hidden />
                    {service.name}
                    {checked && (
                      <span className="rounded-full bg-primary px-2 text-[11px] text-primary-foreground">
                        #{order + 1}
                      </span>
                    )}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {formatDuration(service.durationMinutes)} · {formatVnd(service.basePrice)}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {shown.length === 0 && (
        <p className="text-sm text-muted-foreground">Không có dịch vụ khớp “{filter}”.</p>
      )}
    </div>
  );
}
