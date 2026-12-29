import { computed, onUnmounted, ref } from 'vue';
import { NetworkError } from './api';

export function useEmailCodeCooldown(email: () => string) {
  const clock = ref(Date.now());
  const deadline = ref({ email: '', until: 0 });
  let timer: ReturnType<typeof setInterval> | null = null;
  let active = true;

  const cooldown = computed(() =>
    email().trim().toLowerCase() === deadline.value.email
      ? Math.max(0, Math.ceil((deadline.value.until - clock.value) / 1000))
      : 0,
  );

  function stop() {
    if (timer !== null) clearInterval(timer);
    timer = null;
  }

  function start(target: string, seconds: number) {
    if (!active) return;
    clock.value = Date.now();
    deadline.value = { email: target, until: clock.value + seconds * 1000 };
    if (timer === null) {
      timer = setInterval(() => {
        clock.value = Date.now();
        if (clock.value >= deadline.value.until) stop();
      }, 1000);
    }
  }

  async function requestCode<T>(send: () => Promise<T>): Promise<T> {
    const target = email().trim().toLowerCase();
    try {
      const result = await send();
      start(target, 60);
      return result;
    } catch (error) {
      if (
        error instanceof NetworkError &&
        error.status === 429 &&
        error.retryAfter > 0
      )
        start(target, error.retryAfter);
      throw error;
    }
  }

  onUnmounted(() => {
    active = false;
    stop();
  });
  return { cooldown, requestCode };
}
