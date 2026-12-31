import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './frontend/styles/theme/typography.css';
import './frontend/styles/theme/colors.css';
import './frontend/styles/theme/light.css';
import './frontend/styles/theme/dark.css';
import './frontend/styles/theme/accents.css';
import './frontend/styles/base.css';
import './frontend/styles/components/fields.css';
import './frontend/styles/components/dialog.css';
import './frontend/styles/components/notifications.css';
import './frontend/styles/components/skeleton.css';
import { ThemeProvider } from './frontend/theme/ThemeProvider';
import { applyAppIcon, readAppIcon } from './frontend/theme/appIcon';
import App from './App';
import { coverWhileOpening } from './frontend/nix/stage';
import { paintThemeColor } from './frontend/theme/themeColor';
import { afterOpening, keepOpening } from './opening';
import { watchUpdates } from './update';

applyAppIcon(readAppIcon());
keepOpening();
coverWhileOpening();
afterOpening(() => paintThemeColor());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </StrictMode>,
);

if (import.meta.env.PROD) watchUpdates();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const register = () => void navigator.serviceWorker.register('/sw.js').catch(() => {});
  // The app starts after the opening's first frame: the page may have finished loading before it.
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
}
