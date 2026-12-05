import { Leaf } from 'lucide-react';
import { cn } from '../lib/utils';
export function Brand({
  light = false,
  compact = false,
  href = '/',
}: {
  light?: boolean;
  compact?: boolean;
  href?: string | null;
}) {
  const Element = href ? 'a' : 'span';
  return (
    <Element
      href={href ?? undefined}
      aria-label={href ? (compact ? 'SpaSaaS' : 'An Nhiên Spa') : undefined}
      className={cn('brand', light && 'brand-light')}
    >
      <span className="brand-mark">
        <Leaf strokeWidth={1.5} />
      </span>
      <span>
        <strong>{compact ? 'SpaSaaS' : 'An Nhiên'}</strong>
        <small>{compact ? 'VẬN HÀNH SPA' : 'SPA & WELLNESS'}</small>
      </span>
    </Element>
  );
}
