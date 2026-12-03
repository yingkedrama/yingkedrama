import type { AndroidInfo, UpdateRelease } from './update-controller';

type NativeEvent = Partial<AndroidInfo> & {
  error?: string;
  verified?: boolean;
  path?: string;
};
export type NativeUpdateCall = (
  request: string,
  callback: (response: string) => void,
) => void;

export function createNativeUpdateClient(
  call: NativeUpdateCall,
  readProgress: () => number,
) {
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
    async download(update: UpdateRelease, progress: (n: number) => void) {
      // Every request has one terminal callback. The progress getter is
      // synchronous and independent of the native callback's lifetime.
      const completion = request({ operation: 'download', ...update }, 660000);
      const timer = setInterval(() => progress(readProgress()), 500);
      try {
        const result = await completion;
        if (!result.verified || !result.path)
          throw new Error('安装包校验未完成，请重新下载');
        return result.path;
      } finally {
        clearInterval(timer);
      }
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
      return '下载链接已失效，请重新检查更新';
    case 'UPDATE_DOWNLOAD_TIMEOUT':
      return '下载超时，请检查网络后重试';
    case 'UPDATE_DOWNLOAD_FAILED':
      return '下载中断，请检查网络后重试';
    case 'UPDATE_VERIFY_FAILED':
      return '安装包校验失败，请重新下载';
    case 'UPDATE_CANCELLED':
      return '已取消下载';
    default:
      return '更新组件暂不可用';
  }
}
