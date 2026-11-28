import { useId, type ComponentProps, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, CircleAlert } from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Skeleton } from '../../components/ui/skeleton';
import type { BranchName, DateRange, Page } from './api';
import { addDays, dateText } from './format';
import { errorText, type LoadState } from './state';

export const heading = 'font-heading text-2xl font-semibold tracking-tight';
export const formGrid = 'grid gap-4 md:grid-cols-2';
export const rowList = 'divide-y divide-border';
export const row = 'flex flex-wrap items-center justify-between gap-3 py-3';
export const outlineBadge = 'border border-border bg-transparent text-foreground';

export function ErrorNotice({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <Alert role="alert" variant="destructive">
      <CircleAlert aria-hidden />
      <span>{message}</span>
    </Alert>
  );
}

export function Resource<T>({
  resource,
  loading,
  children,
}: {
  resource: { state: LoadState<T>; reload: () => void };
  loading: string;
  children: (data: T) => ReactNode;
}) {
  const { state, reload } = resource;
  if (state.status === 'loading') {
    return (
      <div className="space-y-2" role="status">
        <span className="sr-only">{loading}</span>
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="space-y-2">
        <ErrorNotice message={errorText(state.error)} />
        <Button size="sm" variant="outline" onClick={reload}>
          Tải lại
        </Button>
      </div>
    );
  }
  return children(state.data);
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-5 text-sm text-muted-foreground">{children}</p>;
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string, hintId?: string) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id, hintId)}
      {hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

export function Select(props: ComponentProps<'select'>) {
  return (
    <select
      className="h-11 w-full rounded-[10px] border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-70"
      {...props}
    />
  );
}

export function BranchSelect({
  label = 'Chi nhánh',
  branches,
  value,
  onChange,
  placeholder = 'Chọn chi nhánh',
  disabled,
}: {
  label?: string;
  branches: readonly BranchName[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <Field label={label}>
      {(id) => (
        <Select
          id={id}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{placeholder}</option>
          {value && !branches.some((branch) => branch.id === value) && (
            <option value={value}>{value}</option>
          )}
          {branches.map((branch) => (
            <option value={branch.id} key={branch.id}>
              {branch.name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

export function WeekPicker({
  range,
  onChange,
}: {
  range: DateRange;
  onChange: (date: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Button
        size="icon"
        variant="outline"
        aria-label="Tuần trước"
        onClick={() => onChange(addDays(range.from, -7))}
      >
        <ChevronLeft />
      </Button>
      <Field label="Chọn tuần">
        {(id) => (
          <Input
            id={id}
            type="date"
            value={range.from}
            onChange={(event) => {
              if (event.target.value) onChange(event.target.value);
            }}
          />
        )}
      </Field>
      <Button
        size="icon"
        variant="outline"
        aria-label="Tuần sau"
        onClick={() => onChange(addDays(range.from, 7))}
      >
        <ChevronRight />
      </Button>
      <span className="pb-3 text-sm text-muted-foreground">
        {dateText(range.from)} – {dateText(range.to)} · Giờ Việt Nam
      </span>
    </div>
  );
}

export function Pager<T>({ data, onPage }: { data: Page<T>; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  if (pages === 1 && data.page === 1) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 pt-3">
      <span className="text-sm text-muted-foreground">
        Trang {data.page}/{pages}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={data.page <= 1}
        onClick={() => onPage(data.page - 1)}
      >
        Trang trước
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={data.page >= pages}
        onClick={() => onPage(data.page + 1)}
      >
        Trang sau
      </Button>
    </div>
  );
}
