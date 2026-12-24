import { createContext, useContext } from 'react';
import type { Namespace, TranslationKey } from '../i18n';

export type NoticeLevel = 'success' | 'info' | 'warning' | 'error';
// Only translation keys can cross this boundary, never a mutation result.
export type NoticeMessage = {
  [NS in Namespace]: readonly [NS, TranslationKey<NS>]
}[Namespace];
export type Notify = (level: NoticeLevel, message: NoticeMessage) => void;

export const NotificationContext = createContext<Notify | null>(null);

export function useNotify(): Notify {
  const notify = useContext(NotificationContext);
  if (!notify) {
    // eslint-disable-next-line idenplane-i18n/no-literal-ui-text -- developer error
    throw new Error('useNotify requires NotificationProvider');
  }
  return notify;
}
