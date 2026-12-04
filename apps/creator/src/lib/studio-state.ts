import { useCallback, useEffect, useRef, useState } from 'react';
import { message, PortalError, request } from './client';

export type Exit = (notice: string) => void;

export function studioError(error: unknown, onExit: Exit) {
  if (
    error instanceof PortalError &&
    (error.status === 401 || error.code === 'CREATOR_REQUIRED')
  ) {
    onExit(message(error));
    return '';
  }
  return message(error);
}

export function useStudioData<T>(path: string, onExit: Exit) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => {
    setBusy(true);
    setError('');
    setRevision((value) => value + 1);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void request<T>(path, undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(studioError(failure, onExit));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [path, revision, onExit]);
  return { data, error, busy, refresh };
}

export function useRequestKey() {
  const pending = useRef<{ input: string; key: string } | null>(null);
  return {
    forInput(input: object) {
      const serialized = JSON.stringify(input);
      if (pending.current?.input !== serialized)
        pending.current = { input: serialized, key: crypto.randomUUID() };
      return pending.current.key;
    },
    reset() {
      pending.current = null;
    },
  };
}
