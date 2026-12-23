import { useEffect, useState } from 'react';
import { ClientEvent, SyncState, type MatrixClient } from 'matrix-js-sdk';

export type ConnectionStatus = 'connected' | 'connecting' | 'reconnecting' | 'offline';

export function useConnection(client: MatrixClient | null): ConnectionStatus {
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'connecting',
  );

  useEffect(() => {
    const handleOffline = () => setStatus('offline');
    const handleOnline = () => {
      setStatus((prev) => (prev === 'offline' ? 'reconnecting' : prev));
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    if (!client) {
      return () => {
        window.removeEventListener('offline', handleOffline);
        window.removeEventListener('online', handleOnline);
      };
    }

    const syncState = client.getSyncState();
    if (!navigator.onLine) {
      setStatus('offline');
    } else if (syncState === SyncState.Syncing || syncState === SyncState.Prepared) {
      setStatus('connected');
    } else if (syncState === SyncState.Reconnecting || syncState === SyncState.Catchup) {
      setStatus('reconnecting');
    } else if (syncState === SyncState.Error) {
      setStatus('offline');
    }

    const onSync = (state: SyncState) => {
      if (!navigator.onLine) {
        setStatus('offline');
        return;
      }
      switch (state) {
        case SyncState.Prepared:
        case SyncState.Syncing:
          setStatus('connected');
          break;
        case SyncState.Catchup:
        case SyncState.Reconnecting:
          setStatus('reconnecting');
          break;
        case SyncState.Error:
        case SyncState.Stopped:
          setStatus('offline');
          break;
        default:
          setStatus('connecting');
      }
    };

    client.on(ClientEvent.Sync, onSync);
    return () => {
      client.off(ClientEvent.Sync, onSync);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [client]);

  return status;
}
