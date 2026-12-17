<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue';
import { onPageHide } from '@dcloudio/uni-app';
import share from './home-screen/share.webp';
import more from './home-screen/more.webp';
import add from './home-screen/add.webp';

const props = defineProps<{
  entry: 'discover' | 'profile';
  tablet?: boolean;
  dark?: boolean;
}>();
const agent = navigator.userAgent;
const ios =
  /iPhone|iPad|iPod/.test(agent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const openedFromHomeScreen =
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  window.matchMedia('(display-mode: standalone)').matches;
const embedded = /MicroMessenger|Weibo|QQ\//i.test(agent);
const visible = ios && !openedFromHomeScreen;
const seenKey = 'hulahoop.web:home-screen-guide-seen';
// Keep each highlighted menu item in view when the phone layout crops the screenshots.
const steps = [
  { title: '在 Safari 中轻点「共享」', image: share, position: '32%' },
  { title: '轻点「查看更多」', image: more, position: '100%' },
  { title: '轻点「添加到主屏幕」', image: add, position: '92%' },
];
const hint = ref(false);
const showing = ref(false);
const guide = ref<HTMLDialogElement | null>(null);
let promptTimer: number | undefined;

function markSeen() {
  try {
    window.sessionStorage.setItem(seenKey, '1');
  } catch {
    // The guide remains usable when browser storage is unavailable.
  }
}

function hideHint() {
  window.clearTimeout(promptTimer);
  hint.value = false;
}

async function showGuide() {
  hideHint();
  markSeen();
  showing.value = true;
  await nextTick();
  const dialog = guide.value;
  if (!dialog) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function closeGuide() {
  guide.value?.close?.();
  showing.value = false;
}

function hideBrokenImage(event: Event) {
  if (event.target instanceof HTMLImageElement)
    event.target.style.display = 'none';
}

onMounted(() => {
  if (!visible || props.entry !== 'discover') return;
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
    if (document.hidden) return;
    markSeen();
    hint.value = true;
    promptTimer = window.setTimeout(hideHint, 5000);
  }, 1400);
});

onPageHide(closeGuide);
onUnmounted(hideHint);
</script>

<template>
  <component
    :is="'button'"
    v-if="visible && entry === 'profile'"
    type="button"
    :class="['install-row', { 'install-dark': dark }]"
    aria-haspopup="dialog"
    @click="showGuide"
  >
    <img class="install-icon" src="/static/brand/icon-96.png" alt="" />
    添加到主屏幕
    <span class="install-chevron" aria-hidden="true">›</span>
  </component>

  <div v-if="hint" :class="['install-hint', { 'install-tablet': tablet }]">
    <component
      :is="'button'"
      type="button"
      class="install-link"
      aria-haspopup="dialog"
      @click="showGuide"
    >
      <img class="install-icon" src="/static/brand/icon-96.png" alt="" />
      添加到主屏幕
      <span class="install-cta">查看教程</span>
    </component>
    <component
      :is="'button'"
      type="button"
      class="install-close"
      aria-label="关闭提示"
      @click="hideHint"
      >×</component
    >
  </div>

  <Teleport v-if="showing" to="body">
    <dialog
      ref="guide"
      autofocus
      class="install-overlay"
      aria-modal="true"
      aria-labelledby="install-title"
      @click.self="closeGuide"
      @close="showing = false"
    >
      <div class="install-panel">
        <div class="install-header">
          <img class="install-logo" src="/static/brand/icon-96.png" alt="" />
          <h2 id="install-title" class="install-title">将呼拉圈添加到主屏幕</h2>
          <component
            :is="'button'"
            type="button"
            class="install-close"
            aria-label="关闭教程"
            @click="closeGuide"
            >×</component
          >
        </div>
        <div class="install-body">
          <p v-if="embedded" class="install-safari">
            请先用 Safari 打开此页，再按下面的步骤操作。
          </p>
          <ol class="install-steps">
            <li
              v-for="(step, index) in steps"
              :key="step.image"
              class="install-step"
            >
              <div class="install-caption">
                <span class="install-number" aria-hidden="true">{{
                  index + 1
                }}</span>
                {{ step.title }}
                <span v-if="index === 1" class="install-skip"
                  >已展开可跳过</span
                >
              </div>
              <img
                class="install-shot"
                :src="step.image"
                :style="{ objectPosition: 'center ' + step.position }"
                alt=""
                @error="hideBrokenImage"
              />
            </li>
          </ol>
          <p class="install-note">
            若有「作为网页 App 打开」，请保持开启。
            <strong class="install-confirm">最后轻点「添加」。</strong>
          </p>
        </div>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.install-row,
.install-link,
.install-close {
  display: flex;
  align-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  font:
    14px/1.4 HulaHoopUIRegular,
    sans-serif;
  color: #201420;
  cursor: pointer;
}
.install-row {
  flex-shrink: 0;
  width: 100%;
  height: 53px;
  gap: 14px;
  padding: 0 2px;
}
.install-dark {
  color: white;
}
.install-icon {
  width: 22px;
  height: 22px;
  border-radius: 6px;
}
.install-chevron {
  margin: 0 3px 0 auto;
  font-size: 17px;
  opacity: 0.7;
}
.install-hint {
  position: fixed;
  z-index: 10;
  left: 12px;
  right: 12px;
  bottom: calc(84px + max(22px, env(safe-area-inset-bottom)));
  display: flex;
  max-width: 360px;
  margin: auto;
  border-radius: 18px;
  background: white;
  box-shadow: 0 4px 24px #57123638;
}
.install-tablet {
  bottom: calc(24px + env(safe-area-inset-bottom));
}
.install-link {
  flex: 1;
  height: 56px;
  padding-left: 14px;
  gap: 9px;
}
.install-cta {
  margin-left: auto;
  padding: 7px 12px;
  border-radius: 18px;
  background: #fce5f1;
  color: #b7195e;
  font-weight: bold;
}
.install-close {
  flex: none;
  justify-content: center;
  width: 44px;
  min-height: 44px;
  font: 24px/1 sans-serif;
  color: #695b69;
}
.install-close:focus-visible {
  outline: 2px solid #c21160;
  outline-offset: -6px;
  border-radius: 50%;
}
.install-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  margin: 0;
  border: 0;
  padding: max(12px, env(safe-area-inset-top))
    max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom))
    max(12px, env(safe-area-inset-left));
  background: #1c091967;
  outline: none;
  color: #301528;
  font:
    14px/1.5 -apple-system,
    sans-serif;
}
.install-overlay[open] {
  display: grid;
  place-items: center;
}
.install-overlay::backdrop {
  background: transparent;
}
.install-panel {
  display: flex;
  flex-direction: column;
  width: min(100%, 396px);
  max-height: 100%;
  min-height: 0;
  border-radius: 24px;
  background: linear-gradient(140deg, #fff9fc, #ffe9f3 48%, #fffafd);
  overflow: hidden;
}
.install-header,
.install-caption {
  display: flex;
  align-items: center;
  gap: 8px;
}
.install-header {
  padding: 8px 6px 6px 18px;
}
.install-logo {
  width: 30px;
  height: 30px;
  border-radius: 8px;
}
.install-title {
  flex: 1;
  font-size: 18px;
  margin: 0;
}
.install-body {
  padding: 0 18px 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.install-safari {
  margin: 0 0 12px;
  color: #ab1857;
}
.install-steps {
  display: grid;
  gap: 12px;
  padding: 0;
  margin: 0;
  list-style: none;
}
.install-step {
  min-width: 0;
}
.install-caption {
  margin-bottom: 7px;
  font-size: 15px;
  font-weight: 600;
}
.install-number {
  flex: none;
  width: 22px;
  line-height: 22px;
  text-align: center;
  background: linear-gradient(145deg, #ff3980, #db0059);
  border-radius: 50%;
  color: white;
}
.install-skip {
  font-size: 12px;
  font-weight: 400;
  color: #79596a;
}
.install-shot {
  display: block;
  box-sizing: border-box;
  width: 100%;
  aspect-ratio: 2.55;
  object-fit: cover;
  border: 2px solid white;
  border-radius: 14px;
  box-shadow: 0 3px 12px #73204a12;
}
.install-note {
  margin: 10px 0 0;
  font-size: 13px;
  color: #695060;
}
.install-confirm {
  display: inline-block;
  color: #aa1558;
}
@media (min-width: 640px) {
  .install-panel {
    width: min(100%, 920px);
  }
  .install-header {
    padding: 12px 6px 12px 50px;
  }
  .install-title {
    flex: none;
    margin-right: auto;
    font-size: 22px;
  }
  .install-logo {
    margin-left: auto;
  }
  .install-steps {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .install-caption {
    font-size: clamp(13px, 1.9vw, 16px);
  }
  .install-note {
    text-align: center;
  }
}
@media (min-width: 640px) and (max-width: 759px) {
  .install-skip {
    display: none;
  }
}
@media (min-width: 640px) and (min-height: 540px) {
  .install-shot {
    aspect-ratio: 1 / 2;
    max-height: calc(100vh - 192px);
  }
}
</style>
