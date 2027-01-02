import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tsconfigPaths from 'vite-tsconfig-paths';
import tailwindcss from '@tailwindcss/vite';

// Per-company Firestore usage metering: every app import of 'firebase/firestore'
// resolves to src/lib/firestoreMeter/meteredFirestore.ts, which re-exports the
// real module with the billed calls wrapped. Files inside firestoreMeter/ (and
// node_modules) still get the real module, so the wrapper can import it.
// Vitest doesn't load this config, so tests keep mocking the real module.
const FIRESTORE_METER_DIR = fileURLToPath(new URL('./src/lib/firestoreMeter/', import.meta.url))
  .replace(/\\/g, '/');
const FIRESTORE_METER_ENTRY = `${FIRESTORE_METER_DIR}meteredFirestore.ts`;

function firestoreMeter(): Plugin {
  const meterDir = FIRESTORE_METER_DIR.toLowerCase();
  return {
    name: 'firestore-meter',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source !== 'firebase/firestore' || !importer) return null;
      const from = importer.replace(/\\/g, '/').split('?')[0].toLowerCase();
      if (from.startsWith(meterDir) || from.includes('/node_modules/')) return null;
      return FIRESTORE_METER_ENTRY;
    },
  };
}

// New-version check (src/lib/appUpdate.ts): every build gets an id, compiled
// into the app as __BUILD_ID__ and written to dist/version.json. An open tab
// polls that file and reloads at a safe moment once the ids differ.
const BUILD_ID = new Date().toISOString();

function buildVersionFile(): Plugin {
  return {
    name: 'build-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ id: BUILD_ID }) });
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  define: {
    __BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  plugins: [firestoreMeter(), buildVersionFile(), react(), tsconfigPaths(), tailwindcss()],
  base: '/',
  optimizeDeps: {
    include: ['qz-tray'],
  },
  resolve: {
    alias: {
      '@': '/src',
    },

  },
  build: {
    rollupOptions: {
      output: {
        // Only Firebase gets a named vendor chunk: every page (including the
        // public storefront) needs it at boot, so it's safe to keep it in one
        // long-cached file. PDF / spreadsheet / image libraries are left to
        // Rollup's automatic splitting on purpose — naming them here used to
        // drag shared helpers (Vite's lazy-import preload helper, Babel's
        // typeof, the CJS interop helper) into vendor-pdf / vendor-spreadsheet,
        // which made the entry chunk statically import both and forced every
        // visitor to download and run ~3MB of pdf.js + SheetJS + ExcelJS
        // before the first render.
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (/[\\/]node_modules[\\/](firebase|@firebase)[\\/]/.test(id)) return 'vendor-firebase';
        },
      },
    },
  },
});
