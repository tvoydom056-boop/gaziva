import { useSyncExternalStore } from 'react';
import {
  getNotificationPrefs,
  subscribeNotificationPrefs,
  type NotificationPrefs,
} from '../lib/notificationPrefs';

export function useNotificationPrefs(): NotificationPrefs {
  return useSyncExternalStore(
    subscribeNotificationPrefs,
    getNotificationPrefs,
    getNotificationPrefs,
  );
}
