import { Leaf } from 'lucide-react';
import { cn } from '../lib/utils';
export function Brand({ light = false, compact = false }: { light?: boolean; compact?: boolean }) {
  return (
    <a href="/" aria-label="SpaSaaS — Khám phá spa" className={cn('brand', light && 'brand-light')}>
      <span className="brand-mark">
        <Leaf strokeWidth={1.5} />
      </span>
      <span>
        <strong>SpaSaaS</strong>
        <small>{compact ? 'VẬN HÀNH SPA' : 'KHÁM PHÁ & ĐẶT LỊCH'}</small>
      </span>
    </a>
  );
}
