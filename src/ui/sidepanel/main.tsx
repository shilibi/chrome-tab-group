import React from 'react';
import { createRoot } from 'react-dom/client';
import '../styles.css';
import { SidePanelApp } from './App';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <SidePanelApp />
    </React.StrictMode>
  );
}
