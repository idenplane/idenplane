import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  // The linked wrapper has its own dev dependencies. Its inject() must use the app's Vue.
  resolve: { dedupe: ['vue', 'vue-router', 'idenplane-sdk'] },
});
