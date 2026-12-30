import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';

const webSrc = fileURLToPath(new URL('../src', import.meta.url));
const mockApi = fileURLToPath(new URL('./mock-api.ts', import.meta.url));
/** Only the strip and Sandboxes page talk to the harness mock; other modules keep the real API client. */
const MOCK_API_IMPORTER = /SessionSandboxesStrip\.tsx$|SandboxesPage\.tsx$/;

function mockWebApi() {
  return {
    name: 'mock-web-api',
    enforce: 'pre' as const,
    resolveId(source: string, importer: string | undefined) {
      if (!importer || !MOCK_API_IMPORTER.test(importer)) return null;
      if (source === '../api' || source === '../../api') return mockApi;
      return null;
    },
  };
}

export default defineConfig({
  plugins: [react(), mockWebApi()],
  root: fileURLToPath(new URL('.', import.meta.url)),
  define: {
    __PUBLIC_ORIGIN__: JSON.stringify('http://127.0.0.1:5198'),
    __APP_VERSION__: JSON.stringify('evidence'),
    __GA_MEASUREMENT_ID__: JSON.stringify(''),
  },
  server: { port: 5198, strictPort: true },
  preview: { port: 5198, strictPort: true },
});