import { reactive } from 'vue';
import { apiBase } from './api';
import { mobileDistribution } from './build-config';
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
let checkedAt = 0;
export async function checkUpdateOnResume() {
  if (
    Date.now() - checkedAt < 6 * 3600000 ||
    ['downloading', 'downloaded', 'installing'].includes(updateState.phase)
  )
    return;
  checkedAt = Date.now();
  await updater.check();
  if (updateState.update && updateState.phase === 'available')
    uni.navigateTo({ url: '/pages/update/index' });
}
