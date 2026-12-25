import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
// Self-hosted webfonts (shipped via node_modules, no external CDN).
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './index.css';
import App from './App';
import { claimForbidden } from './api/client';
import { retryQuery } from './api/errors';
import { AuthProvider } from './context/AuthContext';
import { NotificationProvider } from './context/NotificationProvider';
import { initI18n } from './i18n';

const queryClient = new QueryClient({
  // Claim refusals before a page's potentially asynchronous onError callback.
  mutationCache: new MutationCache({ onError: claimForbidden }),
  defaultOptions: {
    queries: {
      retry: retryQuery,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
});

// Sets <html lang dir> and, for a saved or browser-preferred language other
// than English, fetches its strings before the first paint. Never rejects.
await initI18n();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <NotificationProvider>
            <App />
          </NotificationProvider>
        </AuthProvider>
      </QueryClientProvider>
    </BrowserRouter>
  </StrictMode>,
);
