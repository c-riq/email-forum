import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { loadInstance } from './instance';
import '@fontsource/noto-sans/400.css';
import '@fontsource/noto-sans/500.css';
import '@fontsource/noto-sans/600.css';
import '@fontsource/noto-sans/700.css';
import './styles.css';

const root = document.getElementById('root')!;

loadInstance().then(
  () => createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>
  ),
  error => { root.textContent = `Could not load the forum: ${(error as Error).message}`; }
);
