import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type {
  CreatorApplication,
  DiscussionReport,
  SupportMessage,
  SupportTicket,
} from '@shortvideo/contracts';

const applicationColumns = `id,display_name AS "displayName",contact,introduction,
  status,review_note AS "reviewNote",created_at::text AS "createdAt"`;

export function applications(
  userId: string | null,
  cursor: string | null,
  db?: Db,
) {
  return query<CreatorApplication>(
    `SELECT ${applicationColumns} FROM creator_applications
     WHERE ($1::uuid IS NULL AND status='pending' OR applicant_id=$1)
     AND ($2::uuid IS NULL OR id<$2)
     ORDER BY ${userId ? 'created_at DESC,' : ''}id DESC LIMIT ${userId ? 1 : 21}`,
    [userId, cursor],
    db,
  );
}

export function applicationRetry(userId: string, clientId: string, db: Db) {
  return query<CreatorApplication>(
    `SELECT ${applicationColumns} FROM creator_applications WHERE applicant_id=$1 AND client_id=$2`,
    [userId, clientId],
    db,
  );
}

export function tickets(userId: string | null, cursor: string | null) {
  return query<SupportTicket>(
    `SELECT t.id,t.status,COALESCE(m.body,'') AS preview,t.updated_at::text AS "updatedAt"
     FROM support_tickets t
     LEFT JOIN LATERAL (
       SELECT body FROM support_messages WHERE ticket_id=t.id ORDER BY created_at DESC,id DESC LIMIT 1
     ) m ON true
     WHERE ($1::uuid IS NULL OR t.user_id=$1)
     AND ($2::uuid IS NULL OR t.id<$2)
     ORDER BY t.id DESC LIMIT 21`,
    [userId, cursor],
  );
}

export function ticket(id: string, userId: string | null, db?: Db) {
  return query<{ id: string; status: SupportTicket['status'] }>(
    `SELECT id,status FROM support_tickets WHERE id=$1 AND ($2::uuid IS NULL OR user_id=$2)` +
      (db ? ' FOR UPDATE' : ''),
    [id, userId],
    db,
  );
}

export function supportMessages(id: string, cursor: string | null) {
  return query<SupportMessage>(
    `SELECT id,role,body,created_at::text AS "createdAt" FROM support_messages
     WHERE ticket_id=$1 AND ($2::uuid IS NULL OR (created_at,id)<
       (SELECT created_at,id FROM support_messages WHERE ticket_id=$1 AND id=$2))
     ORDER BY created_at DESC,id DESC LIMIT 21`,
    [id, cursor],
  );
}

export function reports(cursor: string | null) {
  return query<DiscussionReport>(
    `SELECT r.id,r.post_id AS "postId",p.body,r.reason,r.created_at::text AS "createdAt"
     FROM discussion_reports r JOIN discussion_posts p ON p.id=r.post_id
     WHERE r.status='pending' AND ($1::uuid IS NULL OR r.id<$1)
     ORDER BY r.id DESC LIMIT 21`,
    [cursor],
  );
}
