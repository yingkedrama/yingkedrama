<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';

const props = defineProps<{ entry: 'discover' | 'profile'; variant?: 'row' }>();
const agent = navigator.userAgent;
const ios =
  /iPhone|iPad|iPod/.test(agent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const openedFromHomeScreen =
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  window.matchMedia('(display-mode: standalone)').matches;
const embedded = /MicroMessenger|Weibo|QQ\//i.test(agent);
const visible = computed(() => ios && !openedFromHomeScreen);
const seenKey = 'hulahoop.web:home-screen-guide-seen';
let promptTimer: number | undefined;

function showGuide() {
  if (!visible.value) return;
  try {
    window.sessionStorage.setItem(seenKey, '1');
  } catch {
    // The guide remains usable when browser storage is unavailable.
  }
  uni.showToast({
    title: embedded
      ? '先用 Safari 打开，再添加到主屏幕'
      : '点「分享」→「添加到主屏幕」',
    icon: 'none',
    duration: 5000,
  });
}

onMounted(() => {
  if (!visible.value || props.entry !== 'discover') return;
  try {
    if (
      window.sessionStorage.getItem(seenKey) === '1' ||
      window.localStorage.getItem(
        'hulahoop.web:home-screen-guide-dismissed',
      ) === '1'
    )
      return;
  } catch {
    // Without storage, show the automatic hint only once for this mount.
  }
  promptTimer = window.setTimeout(() => {
    if (
      !document.hidden &&
      window.location.hash.startsWith('#/pages/discover/index')
    )
      showGuide();
  }, 1400);
});

onUnmounted(() => {
  if (promptTimer !== undefined) window.clearTimeout(promptTimer);
});
</script>

<template>
  <section
    v-if="visible && entry === 'profile'"
    class="home-screen home-screen--menu"
    aria-label="呼拉圈主屏幕安装"
  >
    <div class="home-screen__row">
      <img class="home-screen__icon" src="/static/brand/icon-192.png" alt="" />
      <component
        :is="'button'"
        type="button"
        class="home-screen__action"
        @click="showGuide"
      >
        <span>添加到主屏幕</span>
      </component>
      <span class="home-screen__chevron" aria-hidden="true">›</span>
    </div>
  </section>
</template>

<style scoped>
.home-screen {
  flex-shrink: 0;
  color: #301528;
}
.home-screen__row {
  display: flex;
  align-items: center;
  height: 53px;
  gap: 14px;
}
.home-screen__icon {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 6px;
}
.home-screen__action {
  flex: 1;
  min-height: 44px;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
  color: #201420;
  font-size: 14px;
  line-height: 1.25;
  font-family: HulaHoopUIRegular;
  font-weight: 400;
  cursor: pointer;
}
.home-screen--menu {
  margin: 0;
  padding: 0 2px;
  border: 0;
  background: transparent;
  border-radius: 0;
}
.home-screen__chevron {
  color: #695b69;
  font-size: 17px;
  margin-right: 3px;
}
</style>
