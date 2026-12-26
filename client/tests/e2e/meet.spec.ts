import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_DIR = path.resolve(__dirname, '..', '..');
const DIST_DIR = path.join(CLIENT_DIR, 'dist');
const SERVER_SCRIPT = path.join(__dirname, 'meet-test-server.py');
const HOST_TEST_TOKEN = 'test-host-token';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function isProxiedApiPath(urlPath: string): boolean {
  return (
    urlPath === '/health' ||
    urlPath === '/api/meet' ||
    urlPath.startsWith('/api/meet/')
  );
}

function startPythonMeetServer(): Promise<{ child: ChildProcess; port: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn('python', ['-X', 'utf8', SERVER_SCRIPT, '--port', '0'], {
      cwd: CLIENT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`Timed out waiting for meet-test-server.py READY. stderr: ${stderrBuf}`));
      }
    }, 10_000);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      for (const line of lines) {
        const match = /^READY\s+(\d+)\s*$/.exec(line.trim());
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ child, port: Number(match[1]) });
          return;
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.once('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    child.once('exit', (code, signal) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(
          new Error(
            `meet-test-server.py exited early (code=${code}, signal=${signal}). stderr: ${stderrBuf}`,
          ),
        );
      }
    });
  });
}

function startStaticAndProxyServer(backendPort: number): Promise<{
  server: http.Server;
  origin: string;
  closeAll: () => Promise<void>;
}> {
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    throw new Error(
      `Missing production build at ${DIST_DIR}. Run "npm.cmd run build" before meet.spec.ts.`,
    );
  }

  const upgradeSockets = new Set<net.Socket>();

  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? '/';
    const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');

    if (isProxiedApiPath(parsedUrl.pathname)) {
      const proxyReq = http.request(
        {
          hostname: '127.0.0.1',
          port: backendPort,
          method: req.method,
          path: rawUrl,
          headers: {
            ...req.headers,
            host: `127.0.0.1:${backendPort}`,
          },
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
          proxyRes.pipe(res);
        },
      );
      proxyReq.on('error', (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
        }
        res.end(JSON.stringify({ detail: `Proxy error: ${err.message}` }));
      });
      req.pipe(proxyReq);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(parsedUrl.pathname);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const relativePath = decodedPath.replace(/^\/+/, '');
    const candidate = path.resolve(DIST_DIR, relativePath || 'index.html');
    const isInsideDist =
      candidate === DIST_DIR || candidate.startsWith(DIST_DIR + path.sep);

    if (!isInsideDist) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    let targetFile = candidate;
    if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
      targetFile = path.join(DIST_DIR, 'index.html');
    }

    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(targetFile).pipe(res);
  });

  server.on('upgrade', (req, clientSocket, head) => {
    const rawUrl = req.url ?? '/';
    const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
    if (!isProxiedApiPath(parsedUrl.pathname)) {
      clientSocket.destroy();
      return;
    }

    const socket = clientSocket as net.Socket;
    const upstream = net.connect(backendPort, '127.0.0.1', () => {
      const headerLines: string[] = [
        `${req.method ?? 'GET'} ${rawUrl} HTTP/${req.httpVersion}`,
      ];
      const rawHeaders = req.rawHeaders;
      for (let i = 0; i < rawHeaders.length; i += 2) {
        const key = rawHeaders[i];
        const value = rawHeaders[i + 1];
        if (!key || value === undefined) continue;
        if (key.toLowerCase() === 'host') {
          headerLines.push(`${key}: 127.0.0.1:${backendPort}`);
        } else {
          headerLines.push(`${key}: ${value}`);
        }
      }
      headerLines.push('', '');
      upstream.write(headerLines.join('\r\n'));
      if (head && head.length > 0) {
        upstream.write(head);
      }
      upstream.pipe(socket);
      socket.pipe(upstream);
    });

    upgradeSockets.add(socket);
    upgradeSockets.add(upstream);

    const cleanup = () => {
      upgradeSockets.delete(socket);
      upgradeSockets.delete(upstream);
      if (!socket.destroyed) socket.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };
    socket.on('error', cleanup);
    upstream.on('error', cleanup);
    socket.on('close', cleanup);
    upstream.on('close', cleanup);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind HTTP server'));
        return;
      }
      const origin = `http://127.0.0.1:${addr.port}`;
      const closeAll = async () => {
        for (const sock of upgradeSockets) {
          sock.destroy();
        }
        upgradeSockets.clear();
        await new Promise<void>((done) => server.close(() => done()));
      };
      resolve({ server, origin, closeAll });
    });
  });
}

async function stopChildProcess(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      resolve();
    }, 3_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill();
  });
}

const HAS_BUNDLED_CHROMIUM = fs.existsSync(chromium.executablePath());

// Give the two microphones distinct tones so we can identify each in the decoded MP3.
function installTestMic(context: BrowserContext, frequency: number) {
  return context.addInitScript((hz) => {
    const devices = navigator.mediaDevices;
    const getMedia = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints) => {
      if (!constraints?.audio || constraints.video) return getMedia(constraints);
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      const output = audio.createMediaStreamDestination();
      tone.frequency.value = hz;
      gain.gain.value = 0.15;
      tone.connect(gain).connect(output);
      tone.start();
      output.stream.addEventListener('inactive', () => void audio.close());
      return output.stream;
    };
  }, frequency);
}

test.use({
  ...(HAS_BUNDLED_CHROMIUM ? {} : { channel: 'chrome' }),
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--mute-audio',
    ],
  },
});

test.describe('Gaziva Telemost live two-browser WebRTC E2E', () => {
  test.describe.configure({ mode: 'serial', timeout: 60_000 });

  let pythonProc: ChildProcess | null = null;
  let origin = '';
  let closeHttpServer: (() => Promise<void>) | null = null;
  let roomCode = '';
  let hostContext: BrowserContext;
  let guestContext: BrowserContext;
  let pageHost: Page;
  let pageGuest: Page;
  const hostMatrixRequests: string[] = [];
  const guestMatrixRequests: string[] = [];

  test.beforeAll(async ({ browser }) => {
    const py = await startPythonMeetServer();
    pythonProc = py.child;

    const web = await startStaticAndProxyServer(py.port);
    origin = web.origin;
    closeHttpServer = web.closeAll;

    hostContext = await browser.newContext({
      permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'],
    });
    guestContext = await browser.newContext({
      permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'],
    });

    await installTestMic(hostContext, 440);
    await installTestMic(guestContext, 880);

    // Seed host Matrix session snapshot (zero live Matrix server needed)
    await hostContext.addInitScript(
      ({ token }) => {
        window.localStorage.setItem(
          'gaziva:session',
          JSON.stringify({
            userId: '@ilya:localhost',
            accessToken: token,
            deviceId: 'E2EHOST',
          }),
        );
      },
      { token: HOST_TEST_TOKEN },
    );

    pageHost = await hostContext.newPage();
    pageGuest = await guestContext.newPage();

    pageHost.on('request', (req) => {
      if (req.url().includes('/_matrix/')) hostMatrixRequests.push(req.url());
    });
    pageGuest.on('request', (req) => {
      if (req.url().includes('/_matrix/')) guestMatrixRequests.push(req.url());
    });
    pageHost.on('pageerror', (err) => console.error('[host pageerror]', err.message));
    pageGuest.on('pageerror', (err) => console.error('[guest pageerror]', err.message));
    pageHost.on('console', (msg) => {
      if (msg.type() === 'error') console.error('[host console.error]', msg.text());
    });
    pageGuest.on('console', (msg) => {
      if (msg.type() === 'error') console.error('[guest console.error]', msg.text());
    });
  });

  test.afterAll(async () => {
    await hostContext?.close();
    await guestContext?.close();
    await closeHttpServer?.();
    await stopChildProcess(pythonProc);
  });

  test('1. Host creates unlimited room and verifies auth + preview privacy', async () => {
    const unauthRes = await fetch(`${origin}/api/meet`, { method: 'POST' });
    expect(unauthRes.status).toBe(401);

    const createRes = await fetch(`${origin}/api/meet`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${HOST_TEST_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Созвон с другом' }),
    });
    expect(createRes.ok).toBe(true);
    const created = (await createRes.json()) as {
      code: string;
      title: string;
      expires_at: number;
    };
    expect(created.code).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(created.title).toBe('Созвон с другом');
    expect(created.expires_at).toBe(0);
    roomCode = created.code;

    const previewRes = await fetch(`${origin}/api/meet/${encodeURIComponent(roomCode)}`);
    expect(previewRes.ok).toBe(true);
    const preview = (await previewRes.json()) as Record<string, unknown>;
    expect(preview.valid).toBe(true);
    expect(preview.created_by).toBeUndefined();
  });

  test('2. Host opens /?meet=<code>, joins without Matrix login, waits and copies link', async () => {
    await pageHost.goto(`${origin}/?meet=${encodeURIComponent(roomCode)}`);

    await expect(pageHost.getByTestId('meet-lobby')).toBeVisible({ timeout: 15_000 });
    await expect(pageHost.getByTestId('login-username')).toHaveCount(0);
    await expect(pageHost.getByText('Вкладка уже открыта')).toHaveCount(0);

    await pageHost.getByTestId('meet-name-input').fill('Илья');
    await pageHost.getByTestId('meet-join-button').click();

    await expect(pageHost.getByTestId('meet-room-screen')).toBeVisible({ timeout: 15_000 });
    await expect(pageHost.getByTestId('meet-room-screen')).toHaveAttribute(
      'data-phase',
      'connected',
      { timeout: 15_000 },
    );
    await expect(pageHost.getByTestId('meet-waiting-card')).toBeVisible({ timeout: 10_000 });

    await pageHost.getByTestId('meet-copy-link').click();
    const copied = await pageHost.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain(`/?meet=${roomCode}`);
    expect(hostMatrixRequests).toEqual([]);
  });

  test('3-4. Guest joins from isolated context and both reach live connected WebRTC state', async () => {
    await pageHost.getByTestId('meet-record-button').click();
    await expect(pageHost.getByTestId('meet-recording-indicator')).toBeVisible();
    await pageGuest.goto(`${origin}/?meet=${encodeURIComponent(roomCode)}`);

    await expect(pageGuest.getByTestId('meet-lobby')).toBeVisible({ timeout: 15_000 });
    await expect(pageGuest.getByText('Созвон с другом')).toBeVisible();
    await expect(pageGuest.getByTestId('meet-lobby-participants')).toContainText('Илья');
    await expect(pageGuest.getByTestId('meet-lobby-participants')).toContainText('Идёт запись');

    await pageGuest.getByTestId('meet-name-input').fill('Максим');
    await pageGuest.getByTestId('meet-join-button').click();

    await expect(pageGuest.getByTestId('meet-room-screen')).toHaveAttribute(
      'data-phase',
      'connected',
      { timeout: 15_000 },
    );
    await expect(pageHost.getByTestId('meet-room-screen')).toHaveAttribute(
      'data-phase',
      'connected',
      { timeout: 15_000 },
    );

    const guestTileOnHost = pageHost
      .locator('[data-testid^="meet-tile-"]:not([data-testid="meet-tile-self"])')
      .filter({ hasText: 'Максим' });
    const hostTileOnGuest = pageGuest
      .locator('[data-testid^="meet-tile-"]:not([data-testid="meet-tile-self"])')
      .filter({ hasText: 'Илья' });

    await expect(guestTileOnHost).toHaveCount(1, { timeout: 15_000 });
    await expect(hostTileOnGuest).toHaveCount(1, { timeout: 15_000 });

    await expect(pageHost.getByText('Вкладка уже открыта')).toHaveCount(0);
    await expect(pageGuest.getByText('Вкладка уже открыта')).toHaveCount(0);
    expect(hostMatrixRequests).toEqual([]);
    expect(guestMatrixRequests).toEqual([]);
  });

  test('Recording mixes a late guest and the host, respects mute and downloads MP3', async () => {
    const indicator = pageGuest.getByTestId('meet-recording-indicator');
    await expect(indicator).toContainText('Илья');
    await pageGuest.setViewportSize({ width: 375, height: 720 });
    await expect(indicator).toBeInViewport();
    await expect(pageGuest.getByTestId('meet-record-button')).toBeInViewport();
    await pageGuest.setViewportSize({ width: 1280, height: 720 });
    await expect(pageHost.locator('audio').first()).toHaveJSProperty('paused', false);
    await pageHost.waitForTimeout(1400);
    await pageGuest.getByTestId('meet-mic-button').click();
    await pageHost.waitForTimeout(1200);
    const downloaded = pageHost.waitForEvent('download');
    await pageHost.getByTestId('meet-record-button').click();
    const mp3 = await downloaded;
    await expect(indicator).toHaveCount(0);
    await expect(pageHost.getByRole('link', { name: 'Скачать MP3 ещё раз' })).toBeVisible();
    expect(mp3.suggestedFilename()).toMatch(/\.mp3$/);
    const bytes = fs.readFileSync(await mp3.path());
    // MPEG-1, Layer III, no CRC.
    expect(bytes.readUInt16BE(0)).toBe(0xfffb);
    const levels = await pageHost.evaluate(async (base64) => {
      const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const audio = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(raw.buffer);
      const samples = audio.getChannelData(0);
      // Measure a 100 ms slice at each frequency, relative to the stop time.
      function level(hz: number, back: number) {
        const start = samples.length - Math.round(back * audio.sampleRate);
        const count = audio.sampleRate / 10;
        let x = 0, y = 0;
        for (let i = 0; i < count; i++) {
          const angle = 2 * Math.PI * hz * i / audio.sampleRate;
          x += samples[start + i]! * Math.cos(angle);
          y += samples[start + i]! * Math.sin(angle);
        }
        return Math.hypot(x, y) / count;
      }
      return { host: level(440, 2), guest: level(880, 2), solo: level(440, 0.6), muted: level(880, 0.6) };
    }, bytes.toString('base64'));
    expect(levels.host).toBeGreaterThan(0.01);
    expect(levels.guest).toBeGreaterThan(0.01);
    expect(levels.solo).toBeGreaterThan(0.01);
    expect(levels.muted).toBeLessThan(0.002);
    await pageGuest.getByTestId('meet-mic-button').click();
  });

  test('5. Mute state syncs from Guest to Host and back', async () => {
    const guestTileOnHost = pageHost
      .locator('[data-testid^="meet-tile-"]:not([data-testid="meet-tile-self"])')
      .filter({ hasText: 'Максим' });

    const guestMicBtn = pageGuest.getByTestId('meet-mic-button');
    // Ensure we transition into muted first regardless of default pref
    if ((await guestMicBtn.getAttribute('aria-pressed')) === 'false') {
      await guestMicBtn.click();
    }
    await guestMicBtn.click();
    await expect(guestTileOnHost).toHaveAttribute('data-muted', 'true', {
      timeout: 10_000,
    });

    await guestMicBtn.click();
    await expect(guestTileOnHost).toHaveAttribute('data-muted', 'false', {
      timeout: 10_000,
    });
  });

  test('6. Guest enables camera and Host receives live WebRTC video stream', async () => {
    const guestTileOnHost = pageHost
      .locator('[data-testid^="meet-tile-"]:not([data-testid="meet-tile-self"])')
      .filter({ hasText: 'Максим' });

    await pageGuest.getByTestId('meet-camera-button').click();

    const remoteVideo = guestTileOnHost.locator('video');
    await expect(remoteVideo).toBeVisible({ timeout: 15_000 });

    await expect
      .poll(
        async () =>
          remoteVideo.evaluate((el) => {
            const video = el as HTMLVideoElement;
            if (video.readyState >= 2) return true;
            const stream = video.srcObject as MediaStream | null;
            return Boolean(stream?.getVideoTracks().some((t) => t.readyState === 'live'));
          }),
        { timeout: 15_000 },
      )
      .toBe(true);
  });

  test('7. Ephemeral chat sends message with linkify and updates unread badge', async () => {
    const messageText = 'Привет! Вот ссылка https://example.com';

    await pageHost.getByTestId('meet-chat-button').click();
    await expect(pageHost.getByTestId('meet-chat-panel')).toBeVisible();
    await pageHost.getByTestId('meet-chat-input').fill(messageText);
    await pageHost.getByTestId('meet-chat-send').click();

    await expect(pageGuest.getByTestId('meet-chat-badge')).toHaveText('1', {
      timeout: 10_000,
    });

    await pageGuest.getByTestId('meet-chat-button').click();
    const guestMsg = pageGuest.getByTestId('meet-chat-message').filter({
      hasText: messageText,
    });
    await expect(guestMsg).toBeVisible({ timeout: 10_000 });
    await expect(guestMsg.locator('a[href="https://example.com"]')).toBeVisible();
  });

  test('8. Guest reloads page, rejoins cleanly, and reconnects without duplicate tiles', async () => {
    await pageGuest.reload();

    await expect(pageGuest.getByTestId('meet-lobby')).toBeVisible({ timeout: 15_000 });
    const nameInput = pageGuest.getByTestId('meet-name-input');
    if (!(await nameInput.inputValue()).trim()) {
      await nameInput.fill('Максим');
    }
    await pageGuest.getByTestId('meet-join-button').click();

    await expect(pageGuest.getByTestId('meet-room-screen')).toHaveAttribute(
      'data-phase',
      'connected',
      { timeout: 15_000 },
    );

    const guestTilesOnHost = pageHost
      .locator('[data-testid^="meet-tile-"]:not([data-testid="meet-tile-self"])')
      .filter({ hasText: 'Максим' });
    const hostTileOnGuest = pageGuest
      .locator('[data-testid^="meet-tile-"]:not([data-testid="meet-tile-self"])')
      .filter({ hasText: 'Илья' });

    await expect(guestTilesOnHost).toHaveCount(1, { timeout: 15_000 });
    await expect(hostTileOnGuest).toHaveCount(1, { timeout: 15_000 });
    expect(guestMatrixRequests).toEqual([]);
  });

  test('Guest leaving saves their recording without ending the room', async () => {
    await pageGuest.getByTestId('meet-record-button').click();
    await expect(pageHost.getByTestId('meet-recording-indicator')).toContainText('Максим');
    const downloaded = pageGuest.waitForEvent('download');
    await pageGuest.getByTestId('meet-hangup-button').click();
    expect((await downloaded).suggestedFilename()).toMatch(/\.mp3$/);
    await expect(pageHost.getByTestId('meet-recording-indicator')).toHaveCount(0);
    await expect(pageHost.getByTestId('meet-room-screen')).toHaveAttribute('data-phase', 'connected');
    await pageGuest.reload();
    await pageGuest.getByTestId('meet-join-button').click();
    await expect(pageGuest.getByTestId('meet-room-screen')).toHaveAttribute('data-phase', 'connected');
  });

  test('9. Host ends meeting for all in UI; Guest transitions to ended and revisit returns 410 state', async () => {
    await expect(pageGuest.getByTestId('meet-end-all-button')).toHaveCount(0);
    await pageGuest.getByTestId('meet-record-button').click();
    await expect(pageHost.getByTestId('meet-recording-indicator')).toContainText('Максим');
    const downloaded = pageGuest.waitForEvent('download');

    const endAllBtn = pageHost.getByTestId('meet-end-all-button');
    await expect(endAllBtn).toBeVisible({ timeout: 10_000 });
    await endAllBtn.click();
    expect((await downloaded).suggestedFilename()).toMatch(/\.mp3$/);

    await expect(pageHost.getByTestId('meet-room-screen')).toHaveAttribute(
      'data-phase',
      'ended',
      { timeout: 10_000 },
    );
    await expect(pageGuest.getByTestId('meet-room-screen')).toHaveAttribute(
      'data-phase',
      'ended',
      { timeout: 10_000 },
    );

    const previewAfterClose = await fetch(
      `${origin}/api/meet/${encodeURIComponent(roomCode)}`,
    );
    expect(previewAfterClose.status).toBe(410);

    await pageGuest.goto(`${origin}/?meet=${encodeURIComponent(roomCode)}`);
    await expect(pageGuest.getByTestId('meet-invalid-state')).toBeVisible({
      timeout: 15_000,
    });
    expect(hostMatrixRequests).toEqual([]);
    expect(guestMatrixRequests).toEqual([]);
  });
});
