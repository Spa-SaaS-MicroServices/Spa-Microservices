import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils';
export function Input({ className, type, ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      type={type}
      className={cn(
        'flex h-12 w-full min-w-0 rounded-[10px] border border-input bg-white px-3.5 py-2 text-sm text-foreground transition-colors placeholder:text-muted-foreground/65 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/15',
        className,
      )}
      {...props}
    />
  );
}
