import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import './index.css';

// Sentry is its own chunk, fetched next to the first render and only when a DSN is set (E1.18).
// Errors thrown before it loads are not reported.
if (import.meta.env.VITE_SENTRY_DSN) {
  import('./lib/sentry.js').then(({ initSentry }) => initSentry());
}

// A tab left open across a deploy asks for chunks that no longer exist: reload once to get the new build.
// The 10 s window stops a reload loop if a chunk is really missing.
window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem('chunkReloadAt') || 0);
  if (Date.now() - last < 10_000) return;
  sessionStorage.setItem('chunkReloadAt', String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
