import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

const KEPT_EMOJI_LOCALES = new Set(['en', 'zh', 'zh-hant']);

/**
 * BlockNote 内置的 emoji-data 会为 24 种语言动态拆分独立 chunk（合计约 2.6MB+）。
 * Lumir 当前仅面向中/英界面，将其余语种重定向到英文回落包，既不破坏运行时又大幅减小构建与安装包体积。
 */
function pruneBlockNoteEmojiLocales(): Plugin {
  return {
    name: 'lumir-prune-blocknote-emoji-locales',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').endsWith('/@blocknote/core/dist/emoji-data.js')) {
        return null;
      }
      const enMatch = code.match(/\ben:\s*\(\)\s*=>\s*import\((["'][^"']+["'])\)/);
      if (!enMatch) return null;
      const enImport = enMatch[1];
      const rewritten = code.replace(
        /((?:["'][a-z-]+["']|\b[a-z]{2}\b)\s*:\s*\(\)\s*=>\s*import\()(["']\.\/([a-z-]+)-[^"']+\.js["'])\)/g,
        (full, prefix, _spec, locale) => {
          if (KEPT_EMOJI_LOCALES.has(locale)) return full;
          return `${prefix}${enImport})`;
        },
      );
      return rewritten === code ? null : { code: rewritten, map: null };
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pruneBlockNoteEmojiLocales()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 1440,
    host: '127.0.0.1',
  },
  preview: {
    port: 4180,
    host: '127.0.0.1',
  },
  build: {
    target: 'esnext',
    sourcemap: false,
    minify: 'terser',
    chunkSizeWarningLimit: 2000,
  },
});
