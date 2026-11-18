import { ChevronLeft, ChevronRight, CircleAlert, RotateCw } from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { errorMessage } from './use-load';

/** Shared list states: loading skeleton and retryable error (BM-05 Màn 6 states). */
export function ListLoading({ label }: { label: string }) {
  return (
    <div role="status" className="space-y-2">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-2/3" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function ListError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <div className="space-y-3">
      <Alert variant="destructive">
        <CircleAlert />
        <span>{errorMessage(error)}</span>
      </Alert>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RotateCw /> Tải lại
      </Button>
    </div>
  );
}

export function EmptyState({ children }: { children: string }) {
  return (
    <p className="rounded-[10px] bg-muted/50 px-4 py-8 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}

export const tableHeadClass =
  'bg-muted/60 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground';

interface PagerProps {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}

export function Pager({ page, pageSize, total, onPage }: PagerProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1) return null;
  return (
    <nav aria-label="Phân trang" className="flex items-center justify-end gap-2 pt-4 text-sm">
      <Button
        variant="outline"
        size="sm"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        aria-label="Trang trước"
      >
        <ChevronLeft />
      </Button>
      <span className="text-muted-foreground">
        Trang {page}/{pages}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
        aria-label="Trang sau"
      >
        <ChevronRight />
      </Button>
    </nav>
  );
}
