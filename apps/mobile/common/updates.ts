import { reactive } from 'vue';
import { apiBase } from './api';
import { mobileDistribution, webBuild } from './build-config';
import { UpdateNoticeController, isUpdatePush } from './update-notice';
import type { UpdateNotice } from './update-notice';
import { UpdateController } from './update-controller';
import type {
  AndroidInfo,
  UpdateRelease,
  UpdateState,
} from './update-controller';
import { createNativeUpdateClient } from './update-native';
import type { NativeUpdateCall } from './update-native';

let bridge: ReturnType<typeof createNativeUpdateClient> | null = null;
export const installUpdateBridge = (
  call: NativeUpdateCall,
  readSnapshot: () => string,
) => {
  bridge = createNativeUpdateClient(call, readSnapshot);
};
function requireBridge() {
  if (!bridge) throw new Error('原生更新组件尚未就绪');
  return bridge;
}
export const updateState = reactive<UpdateState>({
  phase: 'idle',
  progress: 0,
  update: null,
  info: null,
  error: '',
  installPermissionNeeded: false,
});
type StoreUpdate = { versionCode: number; required: boolean; url: string };
export const storeUpdate = reactive<{
  release: StoreUpdate | null;
  error: string;
  checking: boolean;
}>({ release: null, error: '', checking: false });
export const usesStoreUpdate = () =>
  ['app_store', 'google_play'].includes(mobileDistribution);
const storeKey = 'hulahoop.required-store-update:' + mobileDistribution;
const validStoreUrl = (url: string) =>
  mobileDistribution === 'app_store'
    ? /^https:\/\/apps\.apple\.com\/app\/id\d{5,16}$/.test(url)
    : /^https:\/\/play\.google\.com\/store\/apps\/details\?id=[A-Za-z0-9_.]+$/.test(
        url,
      );
export async function checkStoreUpdate() {
  if (storeUpdate.checking) return;
  const code = Number(uni.getAppBaseInfo().appVersionCode);
  if (!Number.isSafeInteger(code) || code < 1) {
    storeUpdate.error = '无法识别当前版本';
    return;
  }
  try {
    const cached = uni.getStorageSync(storeKey);
    const release =
      typeof cached === 'string' ? (JSON.parse(cached) as StoreUpdate) : null;
    if (
      release?.required &&
      release.versionCode > code &&
      validStoreUrl(release.url)
    )
      storeUpdate.release = release;
  } catch {
    /* The server response remains authoritative. */
  }
  storeUpdate.checking = true;
  storeUpdate.error = '';
  try {
    const { update } = await new Promise<{ update: StoreUpdate | null }>(
      (resolve, reject) => {
        uni.request({
          url:
            apiBase() +
            `/app-updates/store?versionCode=${code}&channel=${mobileDistribution}`,
          method: 'GET',
          timeout: 15000,
          success: (r) =>
            r.statusCode === 200
              ? resolve(r.data as { update: StoreUpdate | null })
              : reject(new Error('检查更新失败')),
          fail: () => reject(new Error('网络连接失败，请稍后重试')),
        });
      },
    );
    if (
      update &&
      (!update.required ||
        update.versionCode <= code ||
        !validStoreUrl(update.url))
    )
      throw new Error('更新信息无效');
    storeUpdate.release = update;
    if (update) uni.setStorageSync(storeKey, JSON.stringify(update));
    else uni.removeStorageSync(storeKey);
  } catch (error) {
    storeUpdate.error = error instanceof Error ? error.message : '检查更新失败';
  } finally {
    storeUpdate.checking = false;
  }
}
export const updater = new UpdateController(
  {
    info: async () => {
      if (['app_store', 'google_play'].includes(mobileDistribution))
        throw new Error('此发行版本请通过应用商店更新');
      const result = await requireBridge().request({ operation: 'info' });
      return result as AndroidInfo;
    },
    check: (info) =>
      new Promise<{ update: UpdateRelease | null }>((resolve, reject) => {
        uni.request({
          url:
            apiBase() +
            `/app-updates/check?versionCode=${info.versionCode}&sdk=${info.sdk}&channel=direct_android`,
          method: 'GET',
          timeout: 15000,
          success: (r) => {
            if (r.statusCode === 200)
              resolve(r.data as { update: UpdateRelease | null });
            else reject(new Error('检查更新失败，请稍后重试'));
          },
          fail: () => reject(new Error('网络连接失败，请稍后重试')),
        });
      }),
    download: async (update, progress) =>
      requireBridge().download(update, progress),
    verify: async (update, path) => {
      const result = await requireBridge().request({
        operation: 'verify',
        ...update,
        path,
      });
      if (!result.verified) throw new Error('安装包校验失败');
    },
    canInstall: async () =>
      (await requireBridge().request({ operation: 'permission' })).allowed ===
      true,
    openInstallPermission: async () => {
      await requireBridge().request({ operation: 'permission-settings' });
    },
    install: async (update, path) => {
      const result = await requireBridge().request({
        operation: 'install',
        ...update,
        path,
      });
      if (!result.installerOpened) throw new Error('未能打开系统安装界面');
    },
    restore: (update) => requireBridge().restore(update),
    cancel: () => bridge?.cancel(),
  },
  (state) => Object.assign(updateState, state),
);
function updateBusy() {
  return (
    getCurrentPages().at(-1)?.route === 'pages/update/index' ||
    ['downloading', 'downloaded', 'installing'].includes(updateState.phase)
  );
}
async function currentNotice(): Promise<UpdateNotice | null> {
  if (usesStoreUpdate()) {
    await checkStoreUpdate();
    const release = storeUpdate.release;
    return release
      ? {
          id: mobileDistribution + ':' + release.versionCode,
          versionCode: release.versionCode,
          versionName: '',
          notes: '请前往应用商店升级后继续使用。',
          required: release.required,
        }
      : null;
  }
  await updater.check();
  const release = updateState.update;
  if (!release || (updateState.phase !== 'available' && !release.required))
    return null;
  return {
    id: release.releaseId,
    versionCode: release.versionCode,
    versionName: release.versionName,
    notes: release.notes,
    required: release.required,
  };
}
const noticeController = new UpdateNoticeController({
  check: currentNotice,
  busy: updateBusy,
  prompt: (notice) =>
    new Promise<boolean>((resolve, reject) => {
      uni.showModal({
        title: notice.versionName
          ? '发现新版本 ' + notice.versionName
          : '发现新版本',
        content:
          (notice.required ? '需要升级后继续使用。\n\n' : '') +
          notice.notes.slice(0, 240),
        confirmText: '立即更新',
        cancelText: '稍后再说',
        showCancel: !notice.required,
        success: (result) => resolve(result.confirm),
        fail: () => reject(new Error('更新提示暂不可用')),
      });
    }),
  open: () => {
    const url = '/pages/update/index';
    if (storeUpdate.release?.required || updateState.update?.required)
      uni.reLaunch({ url });
    else uni.navigateTo({ url, fail: () => uni.reLaunch({ url }) });
  },
  postponedUntil: (id) => {
    const value = uni.getStorageSync('hulahoop.update.postponed');
    if (typeof value !== 'string') return 0;
    try {
      const saved = JSON.parse(value) as { id: string; until: number };
      return saved.id === id && Number.isFinite(saved.until) ? saved.until : 0;
    } catch {
      return 0;
    }
  },
  postpone: (id, until) =>
    uni.setStorageSync(
      'hulahoop.update.postponed',
      JSON.stringify({ id, until }),
    ),
  now: () => Date.now(),
});
let updateTimer = 0;
let listening = false;
export function receiveUpdatePush(payload: unknown, clicked = false) {
  if (
    webBuild ||
    mobileDistribution !== 'direct_android' ||
    !isUpdatePush(payload)
  )
    return;
  void noticeController.check(clicked).catch(() => {});
}
export function installUpdateNotifications() {
  if (webBuild || listening) return;
  listening = true;
  // #ifdef APP-ANDROID
  if (mobileDistribution === 'direct_android') {
    try {
      uni.onPushMessage(
        (event) => {
          receiveUpdatePush(
            event.data['payload'] ?? event.data,
            event.type === 'click',
          );
        },
        { requestPermission: true },
      );
      uni.getPushClientId({ success: () => {}, fail: () => {} });
    } catch {
      listening = false; /* Old local test bases may lack the push module. */
    }
  }
  // #endif
}
export function pauseUpdateNotifications() {
  noticeController.hide();
  clearInterval(updateTimer);
  updateTimer = 0;
}
export async function checkUpdateOnResume() {
  if (webBuild) return;
  noticeController.show();
  if (!updateTimer) {
    // Push gives immediate hints; a bounded foreground check recovers missed hints.
    updateTimer = setInterval(
      () => {
        void noticeController.check().catch(() => {});
      },
      300000 + Math.round(Math.random() * 30000),
    );
  }
  await noticeController.check();
}
