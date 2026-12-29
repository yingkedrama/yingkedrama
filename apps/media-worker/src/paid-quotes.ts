import { paidMediaJobsFinished, query } from '@shortvideo/database';

export function paidQuoteApiOrigin(value: string | undefined) {
  if (!value) return null;
  const url = new URL(value);
  const local = ['api', 'localhost', '127.0.0.1', '[::1]'].includes(
    url.hostname,
  );
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('Invalid API_INTERNAL_URL for media worker');
  return url.origin;
}

export async function completePaidQuotes(origin: string) {
  const due = await query<{ id: string; token: string }>(
    `SELECT id,completion_token AS token FROM paid_media_transitions t
     WHERE state='pending' AND quote_id IS NOT NULL AND next_check_at<=now()
       AND ${paidMediaJobsFinished}
     ORDER BY next_check_at,id LIMIT 2`,
  );
  const results = await Promise.allSettled(
    due.map(async ({ id, token }) => {
      const result = await fetch(
        new URL('/internal/paid-media/' + id + '/complete', origin),
        {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token },
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        },
      );
      await result.body?.cancel();
      if (result.status !== 204)
        throw new Error('Paid quote completion request failed');
    }),
  );
  if (results.some((result) => result.status === 'rejected'))
    throw new Error('Paid quote completion will retry');
}
