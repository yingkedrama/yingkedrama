import { transaction } from '@shortvideo/database';
import { rateLimit } from '@shortvideo/runtime';
import { budget } from '@shortvideo/runtime/security';
import { ApiError, requireRow } from '../errors';
import * as repo from '../repositories/publications';
import { normalizeAvatar } from './avatars';
export const backgroundInfo = repo.backgroundInfo;
export const clearBackground = repo.clearBackground;
export async function saveBackground(id: string, request: Request) {
  await rateLimit('creator:background:' + id, 10, 600);
  const image = await budget('creator:background', 2, () =>
    normalizeAvatar(request, true),
  );
  return requireRow(await repo.saveBackground(id, image));
}
export async function readBackground(id: string) {
  return requireRow(await repo.readBackground(id));
}
import type { Actor, PublicationInput } from '@shortvideo/contracts';
import { audit } from '../repositories/auth';
import { page } from './community';
function saved<T>(row: T | undefined) {
  if (!row)
    throw new ApiError(
      409,
      'PUBLICATION_CONFLICT',
      '内容已变更或不可操作，请刷新后重试',
    );
  return row;
}
export async function list(
  owner: string | null,
  cursor: string | null,
  comments = false,
) {
  return page(await repo.list(owner, cursor, comments));
}
export async function create(
  owner: string,
  key: string,
  input: PublicationInput,
) {
  await rateLimit('creator:publication:' + owner, 15, 60);
  return transaction(async (db) => {
    const target = requireRow(
      await repo.target(db, owner, input),
      '请关联本人已发布的剧目和有效分集',
    );
    return saved(await repo.insert(db, owner, key, input, target.episode));
  });
}
export async function change(
  owner: string,
  id: string,
  input:
    | ({ revision: number } & PublicationInput)
    | { revision: number; deleted: true },
) {
  return transaction(async (db) => {
    if ('deleted' in input)
      return saved(
        await repo.change(db, owner, id, input.revision, null, null),
      );
    const target = requireRow(
      await repo.target(db, owner, input),
      '请关联本人已发布的剧目和有效分集',
    );
    return saved(
      await repo.change(db, owner, id, input.revision, input, target.episode),
    );
  });
}
export async function moderate(
  actor: Actor,
  requestId: string,
  comments: boolean,
  id: string,
  input: { revision: number; hidden: boolean },
) {
  return transaction(async (db) => {
    const row = saved(
      await repo.moderate(db, comments, id, input.revision, input.hidden),
    );
    await audit(
      db,
      actor,
      requestId,
      'publication.moderate',
      comments ? 'publication_comment' : 'publication',
      id,
      { hidden: input.hidden },
    );
    return row;
  });
}
export function replies(id: string, cursor: string | null) {
  return transaction(async (db) => {
    requireRow(await repo.visible(db, id));
    return page(await repo.replies(db, id, cursor));
  });
}
export function reply(
  id: string,
  user: string,
  input: { clientId: string; body: string },
) {
  return transaction(async (db) => {
    requireRow(await repo.visible(db, id));
    return saved(await repo.reply(db, id, user, input.clientId, input.body));
  });
}
export function like(id: string, user: string, enabled: boolean) {
  return transaction(async (db) => {
    requireRow(await repo.visible(db, id));
    return repo.like(db, id, user, enabled);
  });
}
