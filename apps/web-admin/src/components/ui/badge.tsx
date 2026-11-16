import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils';
export function Badge({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="badge"
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full bg-secondary px-3 py-1 text-[11px] font-semibold text-primary',
        className,
      )}
      {...props}
    />
  );
}
