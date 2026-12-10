import { inboxKind } from '@shortvideo/contracts';
import type { InboxKind, PublicCreator } from '@shortvideo/contracts';
import {
  inboxItems,
  publicCreator,
  publicWorks,
  readInboxThrough,
} from '../repositories/mobile-social';
import { page, unavailable, withCover } from './community';
import { assetUrl } from './asset-delivery';

export async function inboxSummary(user: string) {
  const counts = { comment: 0, like: 0, follow: 0, notice: 0 };
  // Keep a single database connection at a time per request.
  for (const kind of inboxKind.options)
    counts[kind] = (await inboxItems(user, kind, null, 100, true)).length;
  return counts;
}

export async function inboxPage(
  user: string,
  kind: InboxKind,
  cursor: string | null,
) {
  const rows = await inboxItems(user, kind, cursor, 21);
  const items = rows.slice(0, 20);
  const last = items[19];
  return {
    items,
    nextCursor:
      last && rows.length > 20 ? last.createdAt + '_' + last.id : null,
  };
}

export async function readInbox(
  user: string,
  kind: InboxKind,
  through: string,
) {
  await readInboxThrough(user, kind, through);
  return { ok: true };
}

export async function creatorPage(
  id: string,
  viewer: string | null,
  cursor: string | null,
): Promise<PublicCreator> {
  const profile = await publicCreator(id, viewer);
  if (!profile) throw unavailable();
  const { items, nextCursor } = page(await publicWorks(id, cursor), 12);
  return {
    ...profile,
    works: await Promise.all(
      items.map(
        async ({
          featuredAssetId,
          featuredBucket,
          featuredObjectKey,
          ...work
        }) => ({
          ...(await withCover(work)),
          featuredCoverUrl:
            featuredAssetId && featuredBucket && featuredObjectKey
              ? await assetUrl(
                  featuredAssetId,
                  featuredBucket,
                  featuredObjectKey,
                )
              : null,
        }),
      ),
    ),
    nextCursor,
  };
}
