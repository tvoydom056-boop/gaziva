import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { parseMeetLocation } from './lib/meetLinks';
import { initTheme } from './lib/theme';
import './index.css';

// Apply stored theme before first paint to prevent theme flash
initTheme();

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

async function mount() {
  if (
    import.meta.env.DEV &&
    new URLSearchParams(window.location.search).has('preview')
  ) {
    const { PreviewHarness } = await import('./dev/PreviewHarness');
    createRoot(rootEl!).render(
      <StrictMode>
        <PreviewHarness />
      </StrictMode>,
    );
    return;
  }

  // Standalone Gaziva Telemost route — never downloads matrix-js-sdk or Crypto WASM
  const meetCode = parseMeetLocation(window.location);
  if (meetCode) {
    const { MeetPage } = await import('./pages/MeetPage');
    createRoot(rootEl!).render(
      <StrictMode>
        <MeetPage code={meetCode} />
      </StrictMode>,
    );
    return;
  }

  const { App } = await import('./App');
  createRoot(rootEl!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void mount();
