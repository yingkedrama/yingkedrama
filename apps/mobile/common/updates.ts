import { reactive } from 'vue';
import { apiBase } from './api';
import { mobileDistribution } from './build-config';
import { UpdateController } from './update-controller';
import type {
  AndroidInfo,
  UpdateRelease,
  UpdateState,
} from './update-controller';
type NativeEvent = {
  error?: string;
  progress?: number;
  verified?: boolean;
  path?: string;
  platform?: string;
  packageName?: string;
  versionName?: string;
  versionCode?: number;
  sdk?: number;
};
type NativeCall = (
  request: string,
  callback: (response: string) => void,
) => void;
let call: NativeCall | null = null;
export const installUpdateBridge = (native: NativeCall) => {
  call = native;
};
const native = (body: object, progress?: (n: number) => void) =>
  new Promise<NativeEvent>((resolve, reject) => {
    if (!call) {
      reject(new Error('原生更新组件尚未就绪'));
      return;
    }
    call(JSON.stringify(body), (raw) => {
      try {
        const data = JSON.parse(raw) as NativeEvent;
        if (data.error) {
          reject(
            new Error(
              data.error === 'UPDATE_UNSUPPORTED'
                ? '请通过应用商店更新'
                : '更新组件暂不可用',
            ),
          );
          return;
        }
        if (data.progress !== undefined) {
          progress?.(data.progress);
          return;
        }
        resolve(data);
      } catch {
        reject(new Error('原生更新响应无效'));
      }
    });
  });
export const updateState = reactive<UpdateState>({
  phase: 'idle',
  progress: 0,
  update: null,
  info: null,
  error: '',
});
export const updater = new UpdateController(
  {
    info: async () => {
      if (['app_store', 'google_play'].includes(mobileDistribution))
        throw new Error('此发行版本请通过应用商店更新');
      const result = await native({ operation: 'info' });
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
    download: async (update, progress) => {
      const result = await native(
        { operation: 'download', ...update },
        progress,
      );
      if (!result.verified || !result.path) throw new Error('校验未完成');
      return result.path;
    },
    verify: async (update, path) => {
      const result = await native({ operation: 'verify', ...update, path });
      if (!result.verified) throw new Error('安装包校验失败');
    },
    install: (path) =>
      new Promise<void>((resolve, reject) =>
        uni.installApk({
          filePath: path,
          success: () => resolve(),
          fail: () => reject(new Error('安装未完成')),
        }),
      ),
    cancel: () => {
      if (call) call('{"operation":"cancel"}', () => {});
    },
  },
  (state) => Object.assign(updateState, state),
);
let checkedAt = 0;
export async function checkUpdateOnResume() {
  if (
    Date.now() - checkedAt < 6 * 3600000 ||
    ['downloading', 'installing'].includes(updateState.phase)
  )
    return;
  checkedAt = Date.now();
  await updater.check();
  if (updateState.update && updateState.phase === 'available')
    uni.navigateTo({ url: '/pages/update/index' });
}
