import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { Operator, Permission, Actor } from '@shortvideo/contracts';

export interface CreatorActor {
  id: string;
  role: 'creator';
}

export interface AuthRecord extends Operator {
  passwordHash: string;
  tokenVersion: string;
}
const columns = `a.id,a.username,a.status,a.password_hash AS "passwordHash",a.token_version::text AS "tokenVersion",a.row_version::text AS "rowVersion",(to_jsonb(a.updated_at)#>>'{}') AS "updatedAt",COALESCE((SELECT json_agg(permission) FROM admin_user_permissions WHERE admin_user_id=a.id),'[]') AS permissions`;
export const findLogin = async (username: string) =>
  (
    await query<AuthRecord>(
      `SELECT ${columns} FROM admin_users a WHERE lower(username)=lower($1)`,
      [username],
    )
  )[0];
export const findOperator = async (id: string) =>
  (
    await query<AuthRecord>(
      `SELECT ${columns} FROM admin_users a WHERE id=$1`,
      [id],
    )
  )[0];
export const operators = () =>
  query<Operator>(
    `SELECT a.id,a.username,a.status,a.row_version::text AS "rowVersion",(to_jsonb(a.updated_at)#>>'{}') AS "updatedAt",COALESCE((SELECT json_agg(permission) FROM admin_user_permissions WHERE admin_user_id=a.id),'[]') AS permissions FROM admin_users a ORDER BY a.id DESC LIMIT 100`,
  );
export async function grant(db: Db, id: string, permissions: Permission[]) {
  await db.query('DELETE FROM admin_user_permissions WHERE admin_user_id=$1', [
    id,
  ]);
  await db.query(
    'INSERT INTO admin_user_permissions(admin_user_id,permission) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING',
    [id, [...new Set(permissions)]],
  );
}
export async function audit(
  db: Db,
  actor: Actor | CreatorActor | { role: 'system' },
  requestId: string,
  action: string,
  resourceType: string,
  resourceId: string,
  changes: Record<string, unknown> = {},
) {
  await db.query(
    'INSERT INTO admin_audit_logs(actor_type,admin_user_id,request_id,action,resource_type,resource_id,changes,creator_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [
      actor.role,
      actor.role === 'operator' ? actor.id : null,
      requestId,
      action,
      resourceType,
      resourceId,
      JSON.stringify(changes),
      actor.role === 'creator' ? actor.id : null,
    ],
  );
}
