import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/hoplite-shell.css';
import { App } from './App';

interface PongDesktopBridge {
  readonly isDesktop?: boolean;
  readonly isMacApp?: boolean;
  readonly platform?: string;
}

const bridge = (window as Window & { pongDesktop?: PongDesktopBridge }).pongDesktop;
if (bridge?.isMacApp) {
  document.documentElement.dataset.desktop = 'mac';
}

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
