import React from 'react';
import ReactDOM from 'react-dom/client';
// Fonts are bundled with the app so it never fetches a font from another host and looks the
// same offline. IBM Plex is licensed under the SIL Open Font License 1.1 (see NOTICE).
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import { App } from './App';
import { registerAppShellServiceWorker } from './pwa/registerServiceWorker';
import './styles.css';

registerAppShellServiceWorker();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
