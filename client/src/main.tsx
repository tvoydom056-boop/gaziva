import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';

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

  createRoot(rootEl!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void mount();
