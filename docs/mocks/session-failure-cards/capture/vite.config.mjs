import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {fileURLToPath} from 'node:url';
export default defineConfig({
  plugins:[react()],
  resolve:{alias:{'@orbit/shared':fileURLToPath(new URL('../../../../src/shared/src/index.ts',import.meta.url))}},
  define:{__PUBLIC_ORIGIN__:JSON.stringify('http://localhost:5173'),__APP_VERSION__:JSON.stringify('mock'),__GA_MEASUREMENT_ID__:JSON.stringify('')},
});
