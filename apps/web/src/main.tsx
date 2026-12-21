import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import './styles/reference.css';
import './styles/app-theme.css';

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Web app root element was not found.');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
