import { query, transaction } from '@shortvideo/database';
import type {
  Actor,
  CreatorApplicationInput,
  CreatorApplicationState,
  CreatorDecision,
  SupportInput,
  SupportMessage,
} from '@shortvideo/contracts';
import * as repo from '../repositories/engagement';
import { setCreatorEnabled } from '../repositories/creators';
import { audit } from '../repositories/auth';
import { page } from './community';
import { ApiError, requireRow } from '../errors';

export const applications = async (cursor: string | null) =>
  page(await repo.applications(null, cursor));
export const latestApplication = async (
  user: string,
): Promise<CreatorApplicationState> =>
  (await repo.applications(user, null))[0] ?? { status: 'not_submitted' };
export const tickets = async (user: string | null, cursor: string | null) =>
  page(await repo.tickets(user, cursor));
export const reports = async (cursor: string | null) =>
  page(await repo.reports(cursor));
const idempotencyConflict = () =>
  new ApiError(409, 'IDEMPOTENCY_CONFLICT', '本次提交内容已改变，请重新提交');
const ticketMissing = () => new ApiError(404, 'TICKET_NOT_FOUND', '工单不存在');

export async function submitApplication(
  user: string,
  input: CreatorApplicationInput,
) {
  return transaction(async (db) => {
    const [account] = await query<{ creator_enabled: boolean }>(
      "SELECT creator_enabled FROM users WHERE id=$1 AND status='active' AND account_kind='registered' FOR UPDATE",
      [user],
      db,
    );
    if (!account) throw new ApiError(401, 'ACCOUNT_REQUIRED', '请登录正式账号');
    const [retry] = await repo.applicationRetry(user, input.clientId, db);
    if (retry) {
      if (
        retry.displayName !== input.displayName ||
        retry.contact !== input.contact ||
        retry.introduction !== input.introduction
      )
        throw idempotencyConflict();
      return retry;
    }
    if (account.creator_enabled)
      throw new ApiError(409, 'CREATOR_ALREADY_ENABLED', '已开通创作者身份');
    const [latest] = await repo.applications(user, null, db);
    if (latest?.status === 'pending')
      throw new ApiError(409, 'APPLICATION_PENDING', '已有申请正在审核');
    await db.query(
      'INSERT INTO creator_applications(applicant_id,client_id,display_name,contact,introduction) VALUES($1,$2,$3,$4,$5)',
      [
        user,
        input.clientId,
        input.displayName,
        input.contact,
        input.introduction,
      ],
    );
    return requireRow(
      (await repo.applicationRetry(user, input.clientId, db))[0],
    );
  });
}

export async function reviewApplication(
  actor: Actor,
  requestId: string,
  id: string,
  decision: CreatorDecision,
) {
  return transaction(async (db) => {
    const status = decision.approve ? 'approved' : 'rejected';
    const [row] = await query<{ applicant_id: string }>(
      "UPDATE creator_applications SET status=$2,reviewed_at=now(),review_note=$3 WHERE id=$1 AND status='pending' RETURNING applicant_id",
      [id, status, decision.approve ? '' : decision.note],
      db,
    );
    if (!row)
      throw new ApiError(
        409,
        'APPLICATION_ALREADY_REVIEWED',
        '申请已处理，请刷新',
      );
    if (
      decision.approve &&
      !(await setCreatorEnabled(db, row.applicant_id, true))
    )
      throw new ApiError(409, 'USER_UNAVAILABLE', '账号暂不可开通');
    await audit(
      db,
      actor,
      requestId,
      'creator.application.review',
      'creator_application',
      id,
      { status },
    );
    return { ok: true };
  });
}

export async function createTicket(user: string, input: SupportInput) {
  return transaction(async (db) => {
    const row = requireRow(
      (
        await query<{ id: string }>(
          `INSERT INTO support_tickets(user_id,client_id) VALUES($1,$2)
       ON CONFLICT (user_id,client_id) DO UPDATE SET client_id=excluded.client_id RETURNING id`,
          [user, input.clientId],
          db,
        )
      )[0],
    );
    const [existing] = await query<{ body: string }>(
      "SELECT body FROM support_messages WHERE ticket_id=$1 AND client_id=$2 AND role='user'",
      [row.id, input.clientId],
      db,
    );
    if (existing && existing.body !== input.body) throw idempotencyConflict();
    if (!existing)
      await db.query(
        "INSERT INTO support_messages(ticket_id,client_id,role,body) VALUES($1,$2,'user',$3)",
        [row.id, input.clientId, input.body],
      );
    return row;
  });
}

export async function messages(
  user: string | null,
  id: string,
  cursor: string | null,
) {
  const [ticket] = await repo.ticket(id, user);
  if (!ticket) throw ticketMissing();
  return { ...ticket, ...page(await repo.supportMessages(id, cursor)) };
}

export async function reply(
  id: string,
  user: string | null,
  input: SupportInput,
  operator?: { actor: Actor; requestId: string },
) {
  return transaction(async (db) => {
    const [ticket] = await repo.ticket(id, user, db);
    if (!ticket) throw ticketMissing();
    const role = operator ? 'operator' : 'user';
    const [previous] = await query<SupportMessage>(
      'SELECT id,role,body,created_at::text AS "createdAt" FROM support_messages WHERE ticket_id=$1 AND client_id=$2 AND role=$3',
      [id, input.clientId, role],
      db,
    );
    if (previous) {
      if (previous.body !== input.body) throw idempotencyConflict();
      return previous;
    }
    if (ticket.status === 'closed')
      throw new ApiError(409, 'TICKET_CLOSED', '工单已关闭');
    const [saved] = await query<SupportMessage>(
      'INSERT INTO support_messages (ticket_id,client_id,role,body) VALUES ($1,$2,$3,$4) RETURNING id,role,body,created_at::text AS "createdAt"',
      [id, input.clientId, role, input.body],
      db,
    );
    await db.query(
      'UPDATE support_tickets SET status=$2,updated_at=now() WHERE id=$1',
      [id, operator ? 'answered' : 'open'],
    );
    if (operator)
      await audit(
        db,
        operator.actor,
        operator.requestId,
        'support.reply',
        'support_ticket',
        id,
        {},
      );
    return requireRow(saved);
  });
}

export async function closeTicket(actor: Actor, requestId: string, id: string) {
  return transaction(async (db) => {
    const [ticket] = await repo.ticket(id, null, db);
    if (!ticket) throw ticketMissing();
    if (ticket.status !== 'closed') {
      await db.query(
        "UPDATE support_tickets SET status='closed',updated_at=now() WHERE id=$1",
        [id],
      );
      await audit(
        db,
        actor,
        requestId,
        'support.close',
        'support_ticket',
        id,
        {},
      );
    }
    return { ok: true };
  });
}
