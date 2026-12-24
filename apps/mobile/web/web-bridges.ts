const storageKey = (key: string) => 'hulahoop.web:' + key;
const checkoutKey = storageKey('checkout');
// Cross-tab refresh rotation requires a lock. Older browsers retain tab-scoped sessions.
const persistent = () => {
  if (!navigator.locks) return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export function serializeCredentials<T>(run: () => Promise<T>): Promise<T> {
  return navigator.locks
    ? navigator.locks.request('hulahoop.web:credentials', async () => {
        const storage = persistent();
        if (storage) {
          for (const key of ['yingke.session', 'yingke.device']) {
            const name = storageKey(key);
            const legacy = window.sessionStorage.getItem(name);
            if (legacy && storage.getItem(name) === null)
              storage.setItem(name, legacy);
            if (legacy) window.sessionStorage.removeItem(name);
          }
        }
        return run();
      })
    : run();
}

export function secureGet(key: string) {
  const name = storageKey(key);
  const storage = persistent();
  const saved = storage?.getItem(name);
  if (saved != null) return saved;
  return window.sessionStorage.getItem(name) ?? '';
}

export function secureSet(key: string, value: string) {
  (persistent() ?? window.sessionStorage).setItem(storageKey(key), value);
  return true;
}

export function secureRemove(key: string) {
  const name = storageKey(key);
  // A tab that still has the old format must not restore a signed-out session.
  persistent()?.setItem(name, '');
  window.sessionStorage.removeItem(name);
  return true;
}

type Reply = (value: string) => void;
export const storePlatform = () => 'none';
export const storeCall = (_request: string, reply: Reply) =>
  reply('{"error":"STORE_UNAVAILABLE"}');
export const updateCall = (_request: string, reply: Reply) =>
  reply('{"error":"UPDATE_UNSUPPORTED"}');
export const updateSnapshot = () => '{}';
export const devicePlaybackCall = (_request: string, reply: Reply) =>
  reply('{"error":"DEVICE_UNSUPPORTED"}');

export function openCheckout(url: string) {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (
    target.username ||
    target.password ||
    (target.origin !== 'https://checkout.stripe.com' &&
      !(
        target.origin === 'https://zpayz.cn' &&
        target.pathname === '/submit.php' &&
        target.search
      ))
  )
    return false;
  window.location.assign(target.href);
  return true;
}

export function rememberWebCheckout(value: string) {
  try {
    window.sessionStorage.setItem(checkoutKey, value);
  } catch {}
}

export function readWebCheckout() {
  try {
    return window.sessionStorage.getItem(checkoutKey) ?? '';
  } catch {
    return '';
  }
}

export function clearWebCheckout() {
  try {
    window.sessionStorage.removeItem(checkoutKey);
  } catch {}
}

export function openCheckoutInApp(url: string) {
  window.location.href = url;
}

export function showCheckoutOrderInUrl(orderId: string) {
  const [, query = ''] = window.location.hash.split('?');
  const params = new URLSearchParams(query);
  params.set('orderId', orderId);
  window.history.replaceState(
    window.history.state,
    '',
    '#/pages/purchases/index?' + params,
  );
}

export function openCreatorWorkbench() {
  window.open('https://hulaquan.tv/', '_blank', 'noopener,noreferrer');
  return true;
}

const streams = new Map<string, AbortController>();

export function stopGroupEvents(id: string) {
  streams.get(id)?.abort();
  streams.delete(id);
}

export function startGroupEvents(
  id: string,
  url: string,
  token: string,
  chunk: (value: string) => void,
  end: (status: number) => void,
) {
  stopGroupEvents(id);
  const target = new URL(url, window.location.origin);
  if (
    target.origin !== window.location.origin ||
    !target.pathname.startsWith('/api/v1/community/')
  ) {
    end(400);
    return;
  }
  const controller = new AbortController();
  streams.set(id, controller);
  void (async () => {
    let status = 0;
    try {
      const response = await fetch(target, {
        headers: {
          Accept: 'text/event-stream',
          Authorization: 'Bearer ' + token,
        },
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
      });
      status = response.status;
      if (!response.ok || !response.body) return;
      const decoder = new TextDecoderStream();
      const reader = response.body.pipeThrough(decoder).getReader();
      try {
        while (!controller.signal.aborted) {
          const part = await reader.read();
          if (part.done) return;
          chunk(part.value);
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      status = 0;
    } finally {
      if (streams.get(id) === controller) {
        streams.delete(id);
        end(status);
      }
    }
  })();
}

export function openGroupInvite(url: string) {
  if (
    !url.startsWith('https://qun.qq.com/') &&
    !url.startsWith('https://qm.qq.com/')
  )
    return false;
  window.location.assign(url);
  return true;
}
