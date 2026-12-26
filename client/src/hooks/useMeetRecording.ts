import { useCallback, useEffect, useRef, useState } from 'react';
import { createMeetRecording } from '../lib/meetRecording';
import type { MeetPeerView, MeetRoomPhase } from './useMeetRoom';

type Status = 'idle' | 'starting' | 'recording' | 'saving';

export function useMeetRecording(
  phase: MeetRoomPhase,
  localStream: MediaStream | null,
  micMuted: boolean,
  peers: MeetPeerView[],
  announce: (active: boolean) => void,
) {
  const recorder = useRef<ReturnType<typeof createMeetRecording> | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [download, setDownload] = useState<{ url: string; name: string } | null>(null);
  const active = status === 'recording';

  const stop = useCallback(() => {
    if (!recorder.current) return;
    setStatus('saving');
    setStartedAt(null);
    announce(false);
    recorder.current.stop();
  }, [announce]);

  function toggle() {
    if (active) return stop();
    if (recorder.current || phase !== 'connected') return;
    setError(null);
    setDownload(null);
    setStatus('starting');
    try {
      const name = `Gaziva-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.mp3`;
      recorder.current = createMeetRecording(
        () => {
          setStartedAt(Date.now());
          setStatus('recording');
          announce(true);
        },
        (file) => {
          recorder.current = null;
          announce(false);
          setStartedAt(null);
          setStatus('idle');
          if (!file?.size) {
            setError('Не удалось записать разговор. Проверьте поддержку записи в браузере.');
            return;
          }
          const url = URL.createObjectURL(file);
          const link = document.createElement('a');
          link.href = url;
          link.download = name;
          link.click();
          setDownload({ url, name });
          // The mini bar can close the page component before encoding finishes.
          window.setTimeout(() => {
            URL.revokeObjectURL(url);
            setDownload((prev) => prev?.url === url ? null : prev);
          }, 60_000);
        },
      );
    } catch {
      setStatus('idle');
      setError('Запись MP3 недоступна в этом браузере.');
    }
  }

  useEffect(() => {
    if (phase === 'ended' || phase === 'idle') {
      stop();
      return;
    }
    if (!recorder.current || status === 'saving') return;
    const tracks = new Set<MediaStreamTrack>();
    function add(stream: MediaStream | null) {
      for (const track of stream?.getAudioTracks() ?? []) tracks.add(track);
    }
    if (!micMuted) add(localStream);
    for (const peer of peers) {
      if (!peer.micMuted) add(peer.audioStream);
    }
    try {
      recorder.current.setTracks(tracks);
    } catch {
      // An unusable input must not take down the meeting. Save the audio captured so far.
      stop();
      setError('Запись прервана из-за ошибки аудиоустройства.');
    }
  }, [phase, localStream, micMuted, peers, status, stop]);

  useEffect(() => () => recorder.current?.stop(), []);

  useEffect(() => {
    if (status === 'idle') return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [status]);

  return { status, startedAt, error, download, toggle, active };
}

export type MeetRecording = ReturnType<typeof useMeetRecording>;
