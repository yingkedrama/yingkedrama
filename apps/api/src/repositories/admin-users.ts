import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { uuid } from '@shortvideo/contracts';
import type { AdminUser } from '@shortvideo/contracts';

export const userPageSize = 20;

export function listUsers(search: string, cursor: string | null) {
  return query<AdminUser>(
    `SELECT u.id,COALESCE(u.display_name,'故事收藏家') AS "displayName",u.status,
      (to_jsonb(u.created_at)#>>'{}') AS "createdAt",
      (u.status<>'closed' AND u.creator_enabled) AS "creatorEnabled",
      i.identifier AS email,i.verified_at IS NOT NULL AS "emailVerified"
    FROM users u LEFT JOIN user_identities i ON i.user_id=u.id AND i.kind='email' AND u.status<>'closed'
    WHERE u.account_kind='registered' AND ($1::uuid IS NULL OR u.id<$1)
      AND ($2='' OR u.id=$3::uuid OR lower(u.display_name)=lower($2)
        OR (u.status<>'closed' AND u.id=(SELECT user_id FROM user_identities WHERE kind='email' AND identifier=$4)))
    ORDER BY u.id DESC LIMIT $5`,
    [
      cursor,
      search,
      uuid.safeParse(search).data ?? null,
      search.toLowerCase(),
      userPageSize + 1,
    ],
  );
}

export async function reserveEmail(db: Db, userId: string, email: string) {
  const result = await db.query(
    `INSERT INTO user_identities(user_id,kind,identifier,verified_at)
     VALUES($1,'email',$2,NULL) ON CONFLICT(kind,identifier) DO NOTHING`,
    [userId, email],
  );
  return result.rowCount === 1;
}

export async function changeUserStatus(
  db: Db,
  userId: string,
  status: 'active' | 'disabled',
) {
  const result = await db.query(
    "UPDATE users SET status=$2,updated_at=now() WHERE id=$1 AND status<>'closed' AND account_kind='registered'",
    [userId, status],
  );
  return result.rowCount === 1;
}

export async function lockRegisteredUser(db: Db, userId: string) {
  const [user] = await query<{ status: AdminUser['status'] }>(
    "SELECT status FROM users WHERE id=$1 AND account_kind='registered' FOR UPDATE",
    [userId],
    db,
  );
  return user;
}
