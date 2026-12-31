import * as publications from '../services/publications';
import { saveDramaCovers } from '../services/drama-covers';
import { changeDraftArchive } from '../services/content';
import { draftArchiveInput, dramaCoverSetInput } from '@shortvideo/contracts';
import { Hono } from 'hono';
import { z } from 'zod';
import { digest, rateLimit } from '@shortvideo/runtime';
import { budget } from '@shortvideo/runtime/security';
import {
  completedParts,
  publicationInput,
  editPublication,
  creatorCoverSlot,
  creatorDramaInput,
  creatorDramaQuery,
  creatorDramaSearch,
  creatorDramaUpdate,
  creatorEpisodeInput,
  creatorEpisodeEdit,
  creatorProductQuoteQuery,
  productQuoteInput,
  episodeBatchInput,
  uploadInput,
  uuid,
} from '@shortvideo/contracts';
import type { CreatorActor } from '../repositories/auth';
import { categories } from '../repositories/content';
import * as studio from '../services/creator-studio';
import * as pricing from '../services/product-quotes';
import * as uploads from '../services/uploads';
import { uploadRelayUrl } from '../services/upload-relay';
import { identify } from '../services/identity';
import type { Variables } from './admin';

const partNumber = z.coerce.number().int().min(1).max(684);
const dramaId = (value: string) => uuid.parse(value).toLowerCase();

export function creatorStudioRoutes() {
  const api = new Hono<{ Variables: Variables & { creator: CreatorActor } }>();
  api.use('*', async (c, next) => {
    await rateLimit('creator:studio:ip:' + digest(c.get('remote')), 240, 60);
    await budget('creator:studio', 4, async () => {
      const identity = await identify(
        c.req.header('authorization'),
        'creator_web',
      );
      const actor = { id: identity.userId, role: 'creator' } as const;
      await rateLimit('creator:studio:user:' + actor.id, 150, 60);
      await studio.requireCreator(actor);
      c.set('creator', actor);
      await next();
    });
  });

  api.get('/publications', async (c) =>
    c.json(
      await publications.list(
        c.get('creator').id,
        creatorDramaQuery.parse(c.req.query()).cursor ?? null,
      ),
    ),
  );
  api.post('/publications', async (c) =>
    c.json(
      await publications.create(
        c.get('creator').id,
        uuid.parse(c.req.header('idempotency-key')),
        publicationInput.parse(await c.req.json()),
      ),
      201,
    ),
  );
  api.patch('/publications/:id', async (c) =>
    c.json(
      await publications.change(
        c.get('creator').id,
        uuid.parse(c.req.param('id')),
        editPublication.parse(await c.req.json()),
      ),
    ),
  );
  api.get('/background', async (c) =>
    c.json(await publications.backgroundInfo(c.get('creator').id)),
  );
  api.post('/background', async (c) =>
    c.json(await publications.saveBackground(c.get('creator').id, c.req.raw)),
  );
  api.patch('/background', async (c) =>
    c.json(await publications.clearBackground(c.get('creator').id)),
  );
  api.get('/categories', async (c) => c.json(await categories()));
  api.get('/dramas', async (c) => {
    const filters = creatorDramaSearch.parse(c.req.query());
    return c.json(await studio.listDramas(c.get('creator'), filters));
  });
  api.post('/dramas', async (c) => {
    const actor = c.get('creator');
    await rateLimit('creator:studio:create:' + actor.id, 15, 60);
    return c.json(
      await studio.createDrama(
        actor,
        c.get('requestId'),
        uuid.parse(c.req.header('idempotency-key')),
        creatorDramaInput.parse(await c.req.json()),
      ),
      201,
    );
  });
  api.post('/dramas/:id/archive', async (c) =>
    c.json(
      await changeDraftArchive(
        c.get('creator'),
        c.get('requestId'),
        dramaId(c.req.param('id')),
        uuid.parse(c.req.header('idempotency-key')),
        draftArchiveInput.parse(await c.req.json()),
        'archive',
      ),
    ),
  );
  api.get('/dramas/:id', async (c) =>
    c.json(
      await studio.dramaDetail(c.get('creator'), dramaId(c.req.param('id'))),
    ),
  );
  api.get('/dramas/:id/covers/:slot', async (c) =>
    c.json(
      await studio.coverPreview(
        c.get('creator'),
        dramaId(c.req.param('id')),
        creatorCoverSlot.parse(c.req.param('slot')),
      ),
    ),
  );
  api.post('/dramas/:id/covers', async (c) =>
    c.json(
      await saveDramaCovers(
        c.get('creator'),
        c.get('requestId'),
        dramaId(c.req.param('id')),
        uuid.parse(c.req.header('idempotency-key')),
        dramaCoverSetInput.parse(await c.req.json()),
      ),
    ),
  );
  api.patch('/dramas/:id/episodes/:episodeId', async (c) =>
    c.json(
      await studio.editEpisode(
        c.get('creator'),
        c.get('requestId'),
        dramaId(c.req.param('id')),
        uuid.parse(c.req.param('episodeId')),
        creatorEpisodeEdit.parse(await c.req.json()),
      ),
    ),
  );
  api.patch('/dramas/:id', async (c) =>
    c.json(
      await studio.editDrama(
        c.get('creator'),
        c.get('requestId'),
        dramaId(c.req.param('id')),
        creatorDramaUpdate.parse(await c.req.json()),
      ),
    ),
  );
  api.get('/dramas/:id/pricing', async (c) => {
    const { cursor } = creatorProductQuoteQuery.parse(c.req.query());
    return c.json(
      await pricing.creatorPricing(
        c.get('creator'),
        dramaId(c.req.param('id')),
        cursor,
      ),
    );
  });
  api.post('/dramas/:id/pricing', async (c) => {
    const actor = c.get('creator');
    await rateLimit('creator:studio:pricing:' + actor.id, 30, 60);
    return c.json(
      await pricing.submitQuote(
        actor,
        c.get('requestId'),
        dramaId(c.req.param('id')),
        uuid.parse(c.req.header('idempotency-key')),
        productQuoteInput.parse(await c.req.json()),
      ),
      201,
    );
  });
  api.post('/dramas/:id/pricing/:quoteId/withdraw', async (c) => {
    uuid.parse(c.req.header('idempotency-key'));
    return c.json(
      await pricing.withdrawQuote(
        c.get('creator'),
        c.get('requestId'),
        dramaId(c.req.param('id')),
        uuid.parse(c.req.param('quoteId')),
      ),
    );
  });
  api.post('/dramas/:id/episodes', async (c) => {
    const { title } = creatorEpisodeInput.parse(await c.req.json());
    return c.json(
      await studio.appendEpisode(
        c.get('creator'),
        c.get('requestId'),
        dramaId(c.req.param('id')),
        uuid.parse(c.req.header('idempotency-key')),
        title,
      ),
      201,
    );
  });
  api.post('/dramas/:id/episodes/batch', async (c) =>
    c.json(
      await studio.appendEpisodeBatch(
        c.get('creator'),
        c.get('requestId'),
        dramaId(c.req.param('id')),
        uuid.parse(c.req.header('idempotency-key')),
        episodeBatchInput.parse(await c.req.json()),
      ),
      201,
    ),
  );
  api.post('/dramas/:id/uploads', async (c) => {
    const actor = { ...c.get('creator'), dramaId: dramaId(c.req.param('id')) };
    await rateLimit('creator:studio:upload:' + actor.id, 25, 60);
    const ticket = await uploads.ticket(
      actor,
      c.get('requestId'),
      uuid.parse(c.req.header('idempotency-key')),
      uploadInput.parse(await c.req.json()),
      c.req.query('direct') === '1',
      c.req.query('checksum') === 'sha256',
      c.req.query('blobMultipart') === '1',
    );
    if (ticket.url && !ticket.directFile) {
      ticket.url =
        (await uploadRelayUrl(
          c.req.header('authorization')?.slice(7) ?? '',
          ticket.id,
          null,
          { creatorDramaId: actor.dramaId },
        )) ?? ticket.url;
    }
    return c.json(ticket, 201);
  });
  api.post('/dramas/:id/uploads/:uploadId/renew', async (c) => {
    const actor = { ...c.get('creator'), dramaId: dramaId(c.req.param('id')) };
    await rateLimit('creator:studio:upload:' + actor.id, 25, 60);
    return c.json(
      await uploads.renewBlobMultipart(
        actor,
        uuid.parse(c.req.param('uploadId')),
      ),
    );
  });
  api.get('/dramas/:id/uploads/:uploadId/parts/:part', async (c) => {
    const actor = { ...c.get('creator'), dramaId: dramaId(c.req.param('id')) };
    const uploadId = uuid.parse(c.req.param('uploadId'));
    const part = partNumber.parse(c.req.param('part'));
    const upload = await uploads.videoParts(actor, uploadId, [part]);
    const direct =
      uploads.blobVideoParts(upload) ||
      (c.req.query('direct') === '1' &&
        uploads.directVideoParts(actor, upload));
    return c.json({
      url:
        (direct
          ? null
          : await uploadRelayUrl(
              c.req.header('authorization')?.slice(7) ?? '',
              uploadId,
              part,
              { creatorDramaId: actor.dramaId },
            )) ?? (await uploads.signPart(upload, part, true, direct)),
    });
  });
  api.post('/dramas/:id/uploads/:uploadId/complete', async (c) => {
    const actor = { ...c.get('creator'), dramaId: dramaId(c.req.param('id')) };
    return c.json(
      await uploads.complete(
        actor,
        c.get('requestId'),
        uuid.parse(c.req.param('uploadId')),
        uuid.parse(c.req.header('idempotency-key')),
        completedParts.parse(await c.req.json()),
      ),
    );
  });
  return api;
}
