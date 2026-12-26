import { Mp3Encoder } from '@breezystack/lamejs';

self.onmessage = ({ data }: MessageEvent<{ port: MessagePort; sampleRate: number }>) => {
  const { port, sampleRate } = data;
  const encoder = new Mp3Encoder(1, sampleRate, 96);
  const chunks: BlobPart[] = [];
  let finished = false;

  function finish() {
    if (finished) return;
    finished = true;
    port.close();
    chunks.push(encoder.flush().slice());
    self.postMessage(new Blob(chunks, { type: 'audio/mpeg' }));
  }

  port.onmessage = ({ data }: MessageEvent<Int16Array | 'end'>) => {
    if (data === 'end') return finish();
    const bytes = encoder.encodeBuffer(data);
    if (bytes.length) chunks.push(bytes.slice());
  };
  self.onmessage = () => {
    port.postMessage('stop');
    // A suspended audio context may never acknowledge the final block.
    setTimeout(finish, 1000);
  };
  self.postMessage('ready');
};
