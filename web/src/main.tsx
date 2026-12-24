import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';
import '@fontsource/b612/400.css';
import '@fontsource/b612/700.css';
import '@fontsource/saira-stencil-one/400.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { initLanguage, useLanguage } from './language.ts';
import { LoginGate } from './shell/LoginGate.tsx';
import { initTheme } from './theme.ts';
import { initIncognito } from './incognito.ts';
import { followKeyboard, followTouch } from './shell/keyboard.ts';

initTheme();
initIncognito();
followKeyboard();
followTouch();
initLanguage();

// The language changed draws the whole page again in it.
function Root() {
  const language = useLanguage();
  return (
    <LoginGate key={language}>
      <App />
    </LoginGate>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
