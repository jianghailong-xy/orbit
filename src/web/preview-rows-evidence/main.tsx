import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SessionSandboxesStrip, sessionSandboxesKey } from '../src/components/SessionSandboxesStrip';
import '../src/components/ui/root.css';
import '../src/components/ui/Overlay.css';
import '../src/components/ReviewCard.css';
import 'highlight.js/styles/github.css';
import '../src/components/ui/reset.css';
import '../src/index.css';
import '../src/components/ui/foundation.css';
import '../src/components/settings/Settings.css';
import { ActivePreviewsSection } from '../src/pages/settings/SandboxesPage';
import { setStripMock } from './mock-api';
import { SESSION_ID, SETTINGS_SCENE, STRIP_SCENES } from './scenes';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.documentElement.setAttribute('data-theme', theme);

const scene = params.get('scene') ?? 'connecting-files';
const target = params.get('target') ?? 'strip';

if (target !== 'settings') {
  const row = STRIP_SCENES[scene as keyof typeof STRIP_SCENES] ?? STRIP_SCENES['connecting-files'];
  setStripMock([row]);
}

function StripHarness() {
  const row = STRIP_SCENES[scene as keyof typeof STRIP_SCENES] ?? STRIP_SCENES['connecting-files'];
  const client = useMemo(() => {
    const qc = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          staleTime: Number.POSITIVE_INFINITY,
          refetchOnMount: false,
          refetchOnWindowFocus: false,
        },
      },
    });
    qc.setQueryData(sessionSandboxesKey(SESSION_ID), [row]);
    return qc;
  }, [row]);
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <div data-evidence-root style={{ maxWidth: 560, padding: 16 }}>
          <SessionSandboxesStrip sessionId={SESSION_ID} />
        </div>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function SettingsHarness() {
  const client = useMemo(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }), []);
  const frame = params.get('frame') === 'phone' ? 390 : 720;
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <div className="settings-main" data-evidence-root style={{ maxWidth: frame, padding: 16 }}>
          <ActivePreviewsSection rows={SETTINGS_SCENE} loaded onRefresh={() => undefined} />
        </div>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{target === 'settings' ? <SettingsHarness /> : <StripHarness />}</StrictMode>,
);