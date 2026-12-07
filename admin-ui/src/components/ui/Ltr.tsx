import type { ReactNode } from 'react';
import { cn } from './cn';

export interface LtrProps {
  children: ReactNode;
  /** `span` (default, inline) or `div` (a block, e.g. a code sample). */
  as?: 'span' | 'div';
  className?: string;
  title?: string;
}

/**
 * Keeps a value left-to-right inside right-to-left text: code, JSON, URLs,
 * IDs, emails, client IDs, secrets, claim names. Without it the bidi
 * algorithm reorders the punctuation (`https://x.example/cb` shows as
 * `cb/x.example//:https` around Arabic words).
 *
 * It renders `<bdi dir="ltr">` (or a `div` with `dir="ltr"`), and the lint
 * rule accepts literal text inside it, since such values are never translated.
 *
 *     t('clientCreated', { id })            →  rich('clientCreated', { id: <Ltr>{id}</Ltr> })
 *     <td className="font-mono">{url}</td>  →  <td><Ltr className="font-mono">{url}</Ltr></td>
 *
 * Inputs and textareas for such values take `dir="ltr"` directly.
 */
export function Ltr({ children, as = 'span', className, title }: LtrProps) {
  if (as === 'div') {
    return (
      <div dir="ltr" translate="no" className={cn('text-start', className)} title={title}>
        {children}
      </div>
    );
  }
  return (
    <bdi dir="ltr" translate="no" className={className} title={title}>
      {children}
    </bdi>
  );
}
