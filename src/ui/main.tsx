import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installClosedScreenPressGuard } from './a11y';
import { App } from './App';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('Root container #root not found');
}

// どの部品の受け手よりも先に張る（B511）。
installClosedScreenPressGuard(window);

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
