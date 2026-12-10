import { removeWatchHistory } from '../repositories/watch-history';

// Removing an already absent row is successful; ownership is part of the query.
export async function removeHistory(userId: string, dramaId: string) {
  await removeWatchHistory(userId, dramaId);
  return { ok: true };
}
