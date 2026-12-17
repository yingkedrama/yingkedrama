import { computed, ref, onUnmounted } from 'vue';
import { onReady, onResize, onShow } from '@dcloudio/uni-app';
import { layoutViewportWidth, tabletLayout } from './poster-layout';

export function useScreen() {
  const width = ref(375);
  const height = ref(0);
  const night = ref(false);
  const tablet = computed(() => tabletLayout(width.value, height.value));
  const dark = computed(() => tablet.value && night.value);
  // #ifdef WEB
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  // #endif
  function measure() {
    const info = uni.getWindowInfo();
    width.value = layoutViewportWidth(info.windowWidth);
    height.value = info.windowHeight;
    // #ifdef WEB
    night.value = scheme.matches;
    // #endif
    // #ifndef WEB
    night.value = uni.getSystemInfoSync().osTheme === 'dark';
    // #endif
  }
  measure();
  onReady(measure);
  onResize(measure);
  onShow(measure);
  // #ifdef WEB
  scheme.addEventListener('change', measure);
  onUnmounted(() => scheme.removeEventListener('change', measure));
  // #endif
  return { width, height, tablet, dark };
}
