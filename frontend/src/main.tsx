import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

if (window.pongDesktop?.isMacApp) {
  document.documentElement.dataset.desktop = 'mac';
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
