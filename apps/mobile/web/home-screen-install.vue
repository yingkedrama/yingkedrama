<script setup lang="ts">
import { computed, ref } from 'vue';

const props = defineProps<{ entry: 'discover' | 'profile' }>();
const dismissedKey = 'hulahoop.web:home-screen-guide-dismissed';
const agent = navigator.userAgent;
const ios =
  /iPhone|iPad|iPod/.test(agent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const openedFromHomeScreen =
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  window.matchMedia('(display-mode: standalone)').matches;
const embedded = /MicroMessenger|Weibo|QQ\//i.test(agent);
const expanded = ref(false);
const dismissed = ref(false);

if (ios && props.entry === 'discover') {
  try {
    dismissed.value = window.localStorage.getItem(dismissedKey) === '1';
  } catch {
    // Keep the guide usable when browser storage is unavailable.
  }
}

const visible = computed(
  () =>
    ios &&
    !openedFromHomeScreen &&
    (props.entry === 'profile' || !dismissed.value),
);

function dismiss() {
  dismissed.value = true;
  try {
    window.localStorage.setItem(dismissedKey, '1');
  } catch {
    // The guide stays dismissed on this page even without storage.
  }
}
</script>

<template>
  <section v-if="visible" class="home-screen" aria-label="呼拉圈主屏幕安装">
    <div class="home-screen__row">
      <img class="home-screen__icon" src="/static/brand/icon-192.png" alt="" />
      <component
        :is="'button'"
        type="button"
        class="home-screen__action"
        :aria-expanded="expanded"
        :aria-controls="`home-screen-steps-${entry}`"
        @click="expanded = !expanded"
      >
        <span>添加到主屏幕</span>
        <span class="home-screen__hint">下次从呼拉圈图标直接打开</span>
      </component>
      <component
        :is="'button'"
        v-if="entry === 'discover'"
        type="button"
        class="home-screen__dismiss"
        aria-label="关闭添加到主屏幕提示"
        @click="dismiss"
      >
        <span aria-hidden="true">×</span>
      </component>
    </div>
    <div
      v-show="expanded"
      :id="`home-screen-steps-${entry}`"
      class="home-screen__steps"
    >
      <template v-if="embedded">
        <p>
          请从右上角菜单选择「在浏览器中打开」，或在 Safari 打开
          app.hulaquan.tv。
        </p>
        <p>在 Safari 菜单中选择「分享」→「添加到主屏幕」→「添加」。</p>
      </template>
      <template v-else>
        <ol>
          <li>点浏览器的「分享」，或从浏览器菜单打开「分享」。</li>
          <li>选择「添加到主屏幕」。</li>
          <li>如有「作为网页 App 打开」，保持开启，然后点「添加」。</li>
        </ol>
        <p>找不到该选项时，可在 Safari 的分享菜单中点「编辑操作」添加。</p>
      </template>
    </div>
  </section>
</template>

<style scoped>
.home-screen {
  flex-shrink: 0;
  margin: 2px 0 12px;
  padding: 8px 10px;
  border: 1px solid #f3d9e7;
  border-radius: 15px;
  background: #fff9fc;
  color: #301528;
}
.home-screen__row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.home-screen__icon {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 9px;
}
.home-screen__action,
.home-screen__dismiss {
  min-height: 44px;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: #841044;
  cursor: pointer;
}
.home-screen__action {
  display: grid;
  flex: 1;
  align-content: center;
  gap: 2px;
  text-align: left;
  font-size: 14px;
  line-height: 1.25;
  font-weight: 700;
}
.home-screen__hint {
  color: #695b69;
  font-size: 12px;
  font-weight: 400;
}
.home-screen__dismiss {
  flex: none;
  width: 44px;
  font-size: 25px;
}
.home-screen__steps {
  margin-top: 6px;
  padding: 8px 4px 2px;
  border-top: 1px solid #f3d9e7;
  font-size: 13px;
  line-height: 1.55;
}
.home-screen__steps ol {
  margin: 0;
  padding-inline-start: 20px;
}
.home-screen__steps li {
  display: list-item;
  margin-bottom: 4px;
}
.home-screen__steps p {
  margin: 5px 0;
}
</style>
