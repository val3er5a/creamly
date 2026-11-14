import { useEffect, useState } from 'react';

export async function api(path, options) {
  const response = await fetch('/api' + path, options).catch(() => {
    throw new Error('Не удалось связаться с сервером.');
  });
  if (response.status === 204) return null;

  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error?.message ?? 'Не удалось получить ответ от сервера.');
    error.status = response.status;
    error.code = data?.error?.code;
    error.fields = data?.error?.fields ?? {};
    throw error;
  }
  return data;
}

export async function writeApi(path, method, data) {
  const { csrfToken } = await api('/auth/csrf');
  const form = data instanceof FormData;
  return api(path, {
    method,
    headers: form ? { 'X-CSRF-Token': csrfToken } : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: form || data === undefined ? data : JSON.stringify(data),
  });
}

export function authRequest(action, data) {
  return writeApi('/auth/' + action, 'POST', data);
}

export function useData(path, keepPrevious = false) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api(path, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ path, attempt, data });
      },
      (error) => {
        if (!controller.signal.aborted) setResult({ path, attempt, error });
      },
    );
    return () => controller.abort();
  }, [path, attempt]);

  const current = result?.path === path && result.attempt === attempt;
  const refreshing = !current && keepPrevious && result?.path === path && Boolean(result.data);
  return {
    ...(current || refreshing ? result : { loading: Boolean(path) }),
    refreshing,
    retry: () => retry((number) => number + 1),
  };
}
