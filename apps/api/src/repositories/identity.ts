import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { UserProfile } from '@shortvideo/contracts';
import { digest } from '@shortvideo/runtime';

export async function insertRegisteredUser(
  db: Db,
  displayName: string,
  passwordHash: string | null = null,
) {
  const [user] = await query<{ id: string }>(
    `INSERT INTO users(display_name,account_kind,password_hash) VALUES($1,'registered',$2) RETURNING id`,
    [displayName, passwordHash],
    db,
  );
  return user;
}

export async function revokeUserSessions(db: Db, userId: string) {
  await db.query(
    'UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',
    [userId],
  );
}

export async function hasPendingOrder(db: Db, userId: string) {
  const [order] = await query(
    `SELECT id FROM purchase_orders WHERE user_id=$1 AND status='pending' AND expires_at>now() LIMIT 1`,
    [userId],
    db,
  );
  return Boolean(order);
}

export async function profile(
  id: string,
  db?: Db,
): Promise<UserProfile | undefined> {
  return (
    await query<UserProfile>(
      `SELECT u.id,COALESCE(u.display_name,'故事收藏家') AS "displayName",u.avatar_id AS "avatarId",u.account_kind AS kind,u.password_hash IS NOT NULL AS "hasPassword",u.creator_enabled AS "creatorEnabled",(SELECT identifier FROM user_identities WHERE user_id=u.id AND kind='email') AS email FROM users u WHERE u.id=$1 AND u.status='active'`,
      [id],
      db,
    )
  )[0];
}
export async function updateAvatar(
  userId: string,
  sessionId: string | null,
  image: Buffer,
  creatorWeb: boolean,
) {
  return (
    await query<{ avatarId: string }>(
      `UPDATE users u SET avatar_id=CASE WHEN u.avatar_image=$3 THEN u.avatar_id ELSE gen_random_uuid() END,
        avatar_image=$3,updated_at=now()
       WHERE u.id=$1 AND u.status='active' AND u.account_kind='registered'
        AND (NOT $4::boolean OR u.creator_enabled)
        AND EXISTS (SELECT 1 FROM user_sessions s WHERE s.id=$2 AND s.user_id=u.id
          AND s.revoked_at IS NULL AND s.access_expires_at>now() AND s.expires_at>now())
       RETURNING u.avatar_id AS "avatarId"`,
      [userId, sessionId, image, creatorWeb],
    )
  )[0];
}
export async function avatarImage(avatarId: string) {
  return (
    await query<{ image: Buffer }>(
      `SELECT avatar_image AS image FROM users WHERE avatar_id=$1 AND status='active'`,
      [avatarId],
    )
  )[0]?.image;
}
export async function revokeSession(userId: string, sessionId: string) {
  await query(
    'UPDATE user_sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL',
    [sessionId, userId],
  );
}
export async function mergeGuest(db: Db, target: string, token?: string) {
  if (!token) return;
  const [guest] = await query<{ user_id: string }>(
    `SELECT d.user_id FROM user_devices d JOIN users u ON u.id=d.user_id WHERE d.token_hash=$1 AND d.expires_at>now() AND u.account_kind='guest' AND u.status='active' FOR UPDATE OF u`,
    [digest(token)],
    db,
  );
  if (!guest || guest.user_id === target) return;
  await db.query(
    `INSERT INTO favorites(user_id,drama_id,created_at) SELECT $1,drama_id,created_at FROM favorites WHERE user_id=$2 ON CONFLICT DO NOTHING`,
    [target, guest.user_id],
  );
  await db.query(
    `INSERT INTO watch_progress(user_id,drama_id,episode_id,position_ms,playback_session_id,event_sequence,updated_at,session_started_at) SELECT $1,drama_id,episode_id,position_ms,playback_session_id,event_sequence,updated_at,session_started_at FROM watch_progress WHERE user_id=$2 ON CONFLICT(user_id,drama_id) DO UPDATE SET episode_id=EXCLUDED.episode_id,position_ms=EXCLUDED.position_ms,playback_session_id=EXCLUDED.playback_session_id,event_sequence=EXCLUDED.event_sequence,updated_at=EXCLUDED.updated_at,session_started_at=EXCLUDED.session_started_at WHERE watch_progress.updated_at<EXCLUDED.updated_at`,
    [target, guest.user_id],
  );
  await db.query('DELETE FROM user_devices WHERE user_id=$1', [guest.user_id]);
  await db.query('DELETE FROM favorites WHERE user_id=$1', [guest.user_id]);
  await db.query('DELETE FROM watch_progress WHERE user_id=$1', [
    guest.user_id,
  ]);
  await db.query(
    "UPDATE users SET status='closed',closed_at=now() WHERE id=$1",
    [guest.user_id],
  );
}

export async function clearClosedUser(db: Db, userId: string) {
  await db.query(
    "UPDATE users SET status='closed',closed_at=now(),display_name='已注销用户',password_hash=NULL,creator_enabled=false,avatar_id=NULL,avatar_image=NULL,updated_at=now() WHERE id=$1",
    [userId],
  );
  await db.query('DELETE FROM user_identities WHERE user_id=$1', [userId]);
  await revokeUserSessions(db, userId);
  await db.query('DELETE FROM favorites WHERE user_id=$1', [userId]);
  await db.query('DELETE FROM drama_ratings WHERE user_id=$1', [userId]);
  await db.query('DELETE FROM daily_checkins WHERE user_id=$1', [userId]);
  await db.query('DELETE FROM rainbow_circle_balances WHERE user_id=$1', [
    userId,
  ]);
  await db.query('DELETE FROM watch_progress WHERE user_id=$1', [userId]);
  await db.query('DELETE FROM fan_members WHERE user_id=$1', [userId]);
  await db.query(
    'DELETE FROM creator_follows WHERE user_id=$1 OR creator_id=$1',
    [userId],
  );
  await db.query('DELETE FROM drama_likes WHERE user_id=$1', [userId]);
  await db.query('DELETE FROM community_inbox_reads WHERE user_id=$1', [
    userId,
  ]);
  await db.query('DELETE FROM discussion_likes WHERE user_id=$1', [userId]);
  await db.query('DELETE FROM discussion_posts WHERE author_id=$1', [userId]);
  await db.query('DELETE FROM discussion_reports WHERE reporter_id=$1', [
    userId,
  ]);
  await db.query('DELETE FROM creator_applications WHERE applicant_id=$1', [
    userId,
  ]);
  await db.query('DELETE FROM support_tickets WHERE user_id=$1', [userId]);
  await db.query('DELETE FROM identity_challenges WHERE actor_id=$1', [userId]);
}
