import { useState } from 'react';
import { cn } from '../lib/utils';

/** A tenant's catalog photo takes priority; local editorial photos are explicitly labelled. */
export function ServiceImage({
  name,
  imageUrl,
  className,
  eager = false,
}: {
  name: string;
  imageUrl?: string | null;
  className?: string;
  eager?: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const supplied = imageUrl && /^https?:\/\//i.test(imageUrl) && imageUrl !== failedUrl;
  const fallback = /chăm sóc da|facial|skin|mặt/i.test(name)
    ? '/images/spa-facial.jpg'
    : '/images/spa-massage.jpg';
  return (
    <div className={cn('service-photo', className)}>
      <img
        src={supplied ? imageUrl : fallback}
        alt={supplied ? name : `Ảnh minh họa: ${name}`}
        loading={eager ? 'eager' : 'lazy'}
        onError={supplied ? () => setFailedUrl(imageUrl) : undefined}
      />
      {!supplied && <span className="photo-caption">Ảnh minh họa</span>}
    </div>
  );
}
