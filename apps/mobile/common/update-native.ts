import type { AndroidInfo, UpdateRelease } from './update-controller';

type NativeEvent = Partial<AndroidInfo> & {
  error?: string;
  verified?: boolean;
  path?: string;
  started?: boolean;
  allowed?: boolean;
  opened?: boolean;
  installerOpened?: boolean;
};
export interface DownloadSnapshot {
  releaseId?: string;
  packageName?: string;
  versionCode?: number;
  sizeBytes?: number;
  sha256?: string;
  certificateSha256?: string;
  phase?: string;
  progress?: number;
  path?: string;
  error?: string;
  verified?: boolean;
}
export type NativeUpdateCall = (
  request: string,
  callback: (response: string) => void,
) => void;

export function createNativeUpdateClient(
  call: NativeUpdateCall,
  readSnapshot: () => string,
) {
  function snapshot(update: UpdateRelease): DownloadSnapshot | null {
    const value = JSON.parse(readSnapshot()) as DownloadSnapshot;
    return value &&
      value.releaseId === update.releaseId &&
      value.packageName === update.packageName &&
      value.versionCode === update.versionCode &&
      value.sizeBytes === update.sizeBytes &&
      value.sha256 === update.sha256 &&
      value.certificateSha256 === update.certificateSha256
      ? value
      : null;
  }
  function request(body: object, timeout = 15000) {
    return new Promise<NativeEvent>((resolve, reject) => {
      const deadline = setTimeout(
        () => reject(new Error('更新组件响应超时，请重新检查更新')),
        timeout,
      );
      try {
        call(JSON.stringify(body), (raw) => {
          clearTimeout(deadline);
          let data: NativeEvent;
          try {
            data = JSON.parse(raw) as NativeEvent;
          } catch {
            reject(new Error('原生更新响应无效'));
            return;
          }
          if (data?.error) reject(new Error(nativeErrorMessage(data.error)));
          else if (data && typeof data === 'object') resolve(data);
          else reject(new Error('原生更新响应无效'));
        });
      } catch (error) {
        clearTimeout(deadline);
        reject(error);
      }
    });
  }
  return {
    request,
    async restore(update: UpdateRelease) {
      // Bind persisted native state to all immutable release metadata.
      const value = snapshot(update);
      if (value?.phase === 'downloaded' && value.verified && value.path)
        return {
          phase: 'downloaded' as const,
          path: value.path,
          progress: 100,
        };
      if (value?.phase === 'downloading' || value?.phase === 'verifying')
        return { phase: 'downloading' as const, progress: value.progress ?? 0 };
      return null;
    },
    async download(update: UpdateRelease, progress: (n: number) => void) {
      const accepted = await request({ operation: 'download', ...update });
      if (!accepted.started) throw new Error('更新下载未能启动');
      // The service owns the deadline and terminal state. A suspended JS timer
      // must not turn a successful background download into a timeout.
      return new Promise<string>((resolve, reject) => {
        let timer: ReturnType<typeof setInterval> | null = null;
        const poll = () => {
          try {
            const value = snapshot(update);
            if (!value) throw new Error('下载任务已变化，请重新检查更新');
            if (typeof value.progress === 'number') progress(value.progress);
            if (value.error) throw new Error(nativeErrorMessage(value.error));
            if (value.phase === 'downloaded' && value.verified && value.path) {
              if (timer !== null) clearInterval(timer);
              resolve(value.path);
            } else if (
              !['downloading', 'verifying'].includes(value.phase ?? '')
            )
              throw new Error('下载已中断，请重试');
          } catch (error) {
            if (timer !== null) clearInterval(timer);
            reject(error);
          }
        };
        timer = setInterval(poll, 500);
        poll();
      });
    },
    cancel() {
      call('{"operation":"cancel"}', () => {});
    },
  };
}

function nativeErrorMessage(code: string) {
  switch (code) {
    case 'UPDATE_UNSUPPORTED':
      return '请通过应用商店更新';
    case 'UPDATE_BUSY':
      return '上一项更新操作正在结束，请稍后重试';
    case 'UPDATE_LINK_EXPIRED':
      return '下载链接已失效，请重新检查更新后继续下载';
    case 'UPDATE_DOWNLOAD_TIMEOUT':
      return '下载超时，已保留下载进度，请检查网络后重试';
    case 'UPDATE_DOWNLOAD_FAILED':
      return '下载中断，已保留下载进度，请检查网络后重试';
    case 'UPDATE_INTERRUPTED':
      return '下载任务被系统结束，请重试以继续下载';
    case 'UPDATE_BACKGROUND_UNAVAILABLE':
      return '后台下载服务未能启动，请返回更新页面重试';
    case 'UPDATE_VERIFY_FAILED':
      return '安装包校验失败，请重新下载';
    case 'UPDATE_INSTALL_PERMISSION':
      return '请先允许呼拉圈安装应用，再返回重试安装';
    case 'UPDATE_INSTALL_SETTINGS':
      return '无法打开安装权限设置，请在系统设置中允许呼拉圈安装未知应用';
    case 'UPDATE_INSTALL_FAILED':
      return '未能打开系统安装界面，请确认系统允许呼拉圈安装应用后重试';
    case 'UPDATE_CANCELLED':
      return '已取消下载';
    default:
      return '更新组件暂不可用';
  }
}
