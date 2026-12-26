import captureUrl from './meetCapture.worklet.js?worker&url';

export function createMeetRecording(
  onStarted: () => void,
  onFinished: (file: Blob | null) => void,
) {
  const context = new AudioContext({ sampleRate: 48000 });
  const sources = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>();
  const mixer = context.createDynamicsCompressor();
  mixer.threshold.value = -12;
  mixer.ratio.value = 4;
  let worker: Worker | undefined;
  let started = false;
  let stopping = false;
  let closed = false;
  let timeout = window.setTimeout(() => finish(null), 15000);

  function finish(file: Blob | null) {
    if (closed) return;
    closed = true;
    window.clearTimeout(timeout);
    worker?.terminate();
    for (const source of sources.values()) source.disconnect();
    sources.clear();
    void context.close();
    onFinished(file);
  }

  async function start() {
    await Promise.all([context.resume(), context.audioWorklet.addModule(captureUrl)]);
    if (closed) return;
    const capture = new AudioWorkletNode(context, 'meet-capture', {
      channelCount: 1,
      channelCountMode: 'explicit',
      outputChannelCount: [1],
    });
    capture.onprocessorerror = () => finish(null);
    worker = new Worker(new URL('./meetMp3.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = () => finish(null);
    worker.onmessage = ({ data }: MessageEvent<'ready' | Blob>) => {
      if (closed) return;
      if (data !== 'ready') return finish(data);
      window.clearTimeout(timeout);
      mixer.connect(capture);
      capture.connect(context.destination);
      started = true;
      onStarted();
    };
    worker.postMessage({ port: capture.port, sampleRate: context.sampleRate }, [capture.port]);
  }
  void start().catch(() => finish(null));

  return {
    setTracks(tracks: Set<MediaStreamTrack>) {
      if (closed || stopping) return;
      for (const [track, node] of sources) {
        if (!tracks.has(track)) {
          node.disconnect();
          sources.delete(track);
        }
      }
      for (const track of tracks) {
        if (sources.has(track) || track.readyState === 'ended') continue;
        const node = context.createMediaStreamSource(new MediaStream([track]));
        node.connect(mixer);
        sources.set(track, node);
      }
    },
    stop() {
      if (closed || stopping) return;
      stopping = true;
      if (!started) return finish(null);
      mixer.disconnect();
      worker?.postMessage('stop');
      timeout = window.setTimeout(() => finish(null), 15000);
    },
  };
}
