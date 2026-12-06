import { fileURLToPath } from 'node:url';
import uniPackage from '@dcloudio/vite-plugin-uni';
import { defineConfig } from 'vite';

const local = (path) => fileURLToPath(new URL(path, import.meta.url));
const uni = typeof uniPackage === 'function' ? uniPackage : uniPackage.default;

export default defineConfig({
  plugins: [uni()],
  resolve: {
    alias: [
      {
        find: /^hls\.js$/,
        replacement: local('./web/hls.mjs'),
      },
      {
        find: 'vue',
        replacement: local(
          './node_modules/@dcloudio/uni-h5-vue/dist-x/vue.runtime.esm.js',
        ),
      },
      {
        find: /^.*\/uni_modules\/(yingke-(store|checkout|secure-store|update|device-playback)|hulahoop-events)$/,
        replacement: local('./web-bridges.ts'),
      },
    ],
  },
});
