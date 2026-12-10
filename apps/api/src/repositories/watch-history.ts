import { query } from '@shortvideo/database';

export async function removeWatchHistory(userId: string, dramaId: string) {
  await query('DELETE FROM watch_progress WHERE user_id=$1 AND drama_id=$2', [
    userId,
    dramaId,
  ]);
}
