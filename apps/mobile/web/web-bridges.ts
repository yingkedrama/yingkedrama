const storageKey = (key: string) => 'hulahoop.web:' + key;

export function secureGet(key: string) {
  return window.sessionStorage.getItem(storageKey(key)) ?? '';
}

export function secureSet(key: string, value: string) {
  window.sessionStorage.setItem(storageKey(key), value);
  return true;
}

export function secureRemove(key: string) {
  window.sessionStorage.removeItem(storageKey(key));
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

export function openCheckout(_url: string) {
  return false;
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
