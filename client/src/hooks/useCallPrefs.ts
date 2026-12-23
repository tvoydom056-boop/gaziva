import { useSyncExternalStore } from 'react';
import { getCallPrefs, subscribeCallPrefs, type CallPrefs } from '../lib/callPrefs';

/** Реактивный доступ к локальным настройкам звука для звонков. */
export function useCallPrefs(): CallPrefs {
  return useSyncExternalStore(subscribeCallPrefs, getCallPrefs, getCallPrefs);
}
