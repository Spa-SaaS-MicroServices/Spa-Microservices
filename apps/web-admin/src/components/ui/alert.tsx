import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils';
export function Alert({
  className,
  variant = 'default',
  ...props
}: ComponentProps<'div'> & { variant?: 'default' | 'destructive' | 'success' }) {
  return (
    <div
      data-slot="alert"
      role={variant === 'destructive' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-3 rounded-[10px] border px-4 py-3 text-xs leading-relaxed [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0',
        variant === 'destructive'
          ? 'border-destructive/20 bg-destructive/5 text-destructive'
          : variant === 'success'
            ? 'border-primary/15 bg-secondary/50 text-primary'
            : 'border-border bg-muted/50 text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}
