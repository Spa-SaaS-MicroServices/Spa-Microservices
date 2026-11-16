import { Leaf } from 'lucide-react';
import { cn } from '../lib/utils';
export function Brand({ light = false, compact = false }: { light?: boolean; compact?: boolean }) {
  return (
    <a
      href="/"
      aria-label="An Nhiên Spa — Trang chính"
      className={cn('brand', light && 'brand-light')}
    >
      <span className="brand-mark">
        <Leaf strokeWidth={1.5} />
      </span>
      <span>
        <strong>{compact ? 'SpaSaaS' : 'An Nhiên'}</strong>
        <small>{compact ? 'VẬN HÀNH SPA' : 'SPA & WELLNESS'}</small>
      </span>
    </a>
  );
}
