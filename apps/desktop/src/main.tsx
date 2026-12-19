import '@fontsource-variable/archivo/wdth.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initToken } from './api.ts';
import { App, Gate } from './App.tsx';
import { AppProvider } from './store.tsx';

const root = createRoot(document.getElementById('root') as HTMLElement);
root.render(
  <StrictMode>
    {initToken() ? (
      <AppProvider>
        <App />
      </AppProvider>
    ) : (
      <Gate />
    )}
  </StrictMode>,
);
