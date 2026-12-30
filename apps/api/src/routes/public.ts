import { dramaCast } from '../services/drama-cast';
import { randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { query, transaction } from '@shortvideo/database';
import { env, redis, digest, rateLimit } from '@shortvideo/runtime';
import { PublicCache, BusyError } from '@shortvideo/runtime/cache';
import {
  catalogQuery,
  playbackEventBatch,
  seriesFilter,
  uuid,
} from '@shortvideo/contracts';
import * as repo from '../repositories/content';
import { catalog, signDrama, signBanner } from '../services/content';
import { memoizeCatalog } from '../services/catalog-snapshot';
import { assetUrl, episodeCovers } from '../services/asset-delivery';
import { ApiError, requireRow } from '../errors';
import type { Variables } from './admin';
import { identify } from '../services/identity';
import {
  createPlayback,
  releasePlayback,
  renewPlayback,
} from '../services/media';
import { readBackground } from '../services/publications';
import { readAvatar } from '../services/avatars';
import { removeHistory } from '../services/watch-history';
import type { Identity } from '../services/identity';
import { dramaShare } from './drama-share';
import { actionProof } from '../services/verified-devices';
import {
  protectedPlayback,
  renewProtectedPlayback,
  requiresProtectedPlayback,
} from '../services/protected-playback';

const cache = new PublicCache(redis, env.CACHE_NAMESPACE);
export const publicApi = new Hono<{
  Variables: Variables & { userId: string; identity: Identity };
}>();
publicApi.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  if (!(await rateLimit('public:' + digest(c.get('remote')), 180, 60)))
    throw new ApiError(429, 'RATE_LIMIT', '请求过于频繁，请稍后再试');
  await next();
});
publicApi.route('/share', dramaShare);
publicApi.get('/avatars/:id', async (c) => {
  const image = await readAvatar(uuid.parse(c.req.param('id')));
  return c.body(new Uint8Array(image), 200, {
    'Content-Type': 'image/webp',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
});
publicApi.get('/creator-backgrounds/:id', async (c) => {
  const image = await readBackground(uuid.parse(c.req.param('id')));
  return c.body(new Uint8Array(image), 200, {
    'Content-Type': 'image/webp',
    'X-Content-Type-Options': 'nosniff',
  });
});
const readCategories = memoizeCatalog('categories', () =>
  cache.get(
    'categories:default',
    () =>
      transaction(async (db) => {
        await db.query(
          'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY',
        );
        const [generation] = await query<{ revision: string }>(
          "SELECT revision::text FROM cache_generations WHERE domain='categories' AND entity_key='default'",
          [],
          db,
        );
        return {
          value: await repo.categories(db),
          revision: generation?.revision ?? '0',
        };
      }),
    120000,
  ),
);
publicApi.get('/official-group', async (c) => {
  const group = await repo.officialGroup();
  return c.json(
    group?.enabled
      ? {
          enabled: true,
          name: group.name,
          number: group.number,
          url: group.url,
        }
      : { enabled: false, name: '', number: '', url: '' },
  );
});
publicApi.get('/categories', async (c) => {
  const data = await readCategories();
  if (
    !c.req.header('Authorization') &&
    !c.req.header('Cookie') &&
    !new URL(c.req.url).search
  )
    c.header('Vercel-CDN-Cache-Control', 'public, s-maxage=30');
  return c.json(data);
});
publicApi.post('/devices', async (c) => {
  if (!(await rateLimit('device:' + digest(c.get('remote')), 10, 3600)))
    throw new ApiError(429, 'DEVICE_LIMIT', '设备创建次数过多');
  const token = randomBytes(32).toString('hex');
  const userId = await transaction(async (db) => {
    const [u] = await query<{ id: string }>(
      "INSERT INTO users(display_name) VALUES('故事收藏家') RETURNING id",
      [],
      db,
    );
    const id = requireRow(u).id;
    await db.query(
      `INSERT INTO user_devices(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '90 days')`,
      [digest(token), id],
    );
    return id;
  });
  return c.json({ token, userId }, 201);
});
const readHome = memoizeCatalog('home', () =>
  cache.get('home:default', () =>
    transaction(async (db) => {
      await db.query(
        'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY',
      );
      const [g] = await query<{ revision: string }>(
        `SELECT revision::text FROM cache_generations WHERE domain='home' AND entity_key='default'`,
        [],
        db,
      );
      let dramas = (await repo.dramas({ limit: 24, q: '' }, true, db)).slice(
        0,
        24,
      );
      const banners = await repo.banners(db);
      const slots = await repo.recommendations(db);
      const ids = [
        ...new Set(slots.filter((s) => s.enabled).flatMap((s) => s.dramaIds)),
      ].filter((id) => !dramas.some((d) => d.id === id));
      if (ids.length)
        dramas = [...dramas, ...(await repo.publishedDramasByIds(ids, db))];
      const visible = await query<{ id: string }>(
        `SELECT id FROM dramas WHERE status='published' AND id=ANY($1::uuid[])`,
        [banners.map((b) => b.targetDramaId)],
        db,
      );
      return {
        revision: g?.revision ?? '1',
        value: {
          dramas,
          banners: banners.filter(
            (b) =>
              b.status === 'enabled' &&
              visible.some((d) => d.id === b.targetDramaId),
          ),
          slots: slots.filter((s) => s.enabled),
        },
      };
    }),
  ),
);
publicApi.get('/home', async (c) => {
  const data = await readHome();
  const now = Date.now();
  const response = {
    dramas: await Promise.all(data.dramas.map((row) => signDrama(row, true))),
    banners: await Promise.all(
      data.banners
        .filter(
          (b) =>
            (!b.startsAt || Date.parse(b.startsAt) <= now) &&
            (!b.endsAt || Date.parse(b.endsAt) > now),
        )
        .map((row) => signBanner(row, true)),
    ),
    slots: data.slots,
  };
  const nextBoundary = data.banners.reduce((next, banner) => {
    for (const date of [banner.startsAt, banner.endsAt]) {
      const time = date ? Date.parse(date) : NaN;
      if (time > now) next = Math.min(next, time);
    }
    return next;
  }, now + 15_000);
  const ttl = Math.floor((nextBoundary - Date.now()) / 1000);
  // Signed assets have a five-minute lifetime on the gateway. Leave the
  // direct-storage mode uncached rather than relying on its signer settings.
  if (
    ttl > 0 &&
    process.env.MEDIA_PUBLIC_BASE_URL &&
    !c.req.header('Authorization') &&
    !c.req.header('Cookie') &&
    !new URL(c.req.url).search
  )
    c.header('Vercel-CDN-Cache-Control', `public, s-maxage=${ttl}`);
  return c.json(response);
});
let searches = 0,
  searchWindow = 0,
  searchCount = 0;
publicApi.get('/dramas', async (c) => {
  const filters = catalogQuery.parse(c.req.query());
  const now = Date.now();
  if (now - searchWindow >= 1000) {
    searchWindow = now;
    searchCount = 0;
  }
  if (searches >= 4 || searchCount >= 20) throw new BusyError();
  searchCount++;
  searches++;
  try {
    return c.json(await catalog(filters));
  } finally {
    searches--;
  }
});
publicApi.get('/dramas/:id', async (c) => {
  const id = uuid.parse(c.req.param('id'));
  const row = await cache.get(
    'drama:' + id,
    async () => {
      const d = await repo.dramaById(id);
      return {
        value: d?.status === 'published' ? d : null,
        revision: d?.rowVersion ?? '1',
      };
    },
    120000,
  );
  if (!row) throw new ApiError(404, 'NOT_FOUND', '剧目暂不可用');
  // Display metadata may be briefly stale; playback authorization below always checks current database state.
  const episodes = await cache.get('episodes:' + id, () =>
    transaction(async (db) => {
      await db.query(
        'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY',
      );
      const [g] = await query<{ revision: string }>(
        `SELECT revision::text FROM cache_generations WHERE domain='episodes' AND entity_key=$1`,
        [id],
        db,
      );
      return {
        revision: g?.revision ?? '1',
        value: await repo.episodes(id, true, db),
      };
    }),
  );
  const covers = await episodeCovers(episodes);
  return c.json({
    drama: await signDrama(row),
    cast: (await dramaCast(id)).map(({ imageAssetId: _, ...member }) => member),
    episodes: episodes.map((e) => ({
      id: e.id,
      dramaId: e.dramaId,
      title: e.title,
      ...(e.coverAssetId
        ? { coverUrl: covers.get(e.coverAssetId) ?? null }
        : {}),
      episodeNo: e.episodeNo,
      durationMs: e.durationMs,
      accessPolicy: e.accessPolicy,
      ...(e.accessPolicy === 'paid' &&
      e.trialReady &&
      !requiresProtectedPlayback(e.dramaId, e.accessPolicy)
        ? { trialSeconds: e.trialSeconds }
        : {}),
      ...(requiresProtectedPlayback(e.dramaId, e.accessPolicy)
        ? { devicePlaybackRequired: true }
        : {}),
    })),
  });
});
publicApi.use('/me/*', async (c, next) => {
  const identity = await identify(c.req.header('authorization'));
  c.set('userId', identity.userId);
  c.set('identity', identity);
  await next();
});
publicApi.get('/me/library', async (c) => {
  const series = seriesFilter.parse(c.req.query('series') ?? 'all');
  const rows = await query<{
    drama_id: string;
    episode_id: string | null;
    position_ms: string | null;
    updated_at: string | null;
  }>(
    `SELECT f.drama_id,w.episode_id,w.position_ms::text,w.updated_at::text FROM favorites f LEFT JOIN watch_progress w ON w.user_id=f.user_id AND w.drama_id=f.drama_id AND EXISTS(SELECT 1 FROM episodes e WHERE e.id=w.episode_id AND e.deleted_at IS NULL) JOIN dramas d ON d.id=f.drama_id WHERE f.user_id=$1 AND d.status='published' AND ($2='all' OR d.series_status=$2) ORDER BY f.created_at DESC,f.drama_id LIMIT 100`,
    [c.get('userId'), series],
  );
  const catalog = await query<{
    id: string;
    title: string;
    categoryName: string | null;
    coverAssetId: string | null;
    coverBucket: string | null;
    coverKey: string | null;
    coverHasCardImage: boolean | null;
    coverHasDisplayImage: boolean | null;
    seriesStatus: 'ongoing' | 'completed';
    publishedCount: number;
  }>(
    `SELECT d.id,d.title,d.series_status AS "seriesStatus",(SELECT count(*)::int FROM episodes e WHERE e.drama_id=d.id AND e.status='published') AS "publishedCount",c.name AS "categoryName",d.cover_asset_id AS "coverAssetId",a.bucket AS "coverBucket",a.object_key AS "coverKey",a.has_card_image AS "coverHasCardImage",a.has_display_image AS "coverHasDisplayImage" FROM dramas d LEFT JOIN categories c ON c.id=d.category_id LEFT JOIN operation_assets a ON a.id=d.cover_asset_id WHERE d.id=ANY($1::uuid[])`,
    [rows.map((r) => r.drama_id)],
  );
  const items = await Promise.all(
    rows.map(async (r) => {
      const d = requireRow(catalog.find((d) => d.id === r.drama_id));
      return {
        id: d.id,
        title: d.title,
        categoryName: d.categoryName,
        seriesStatus: d.seriesStatus,
        publishedCount: d.publishedCount,
        coverUrl:
          d.coverAssetId && d.coverBucket && d.coverKey
            ? await assetUrl(
                d.coverAssetId,
                d.coverBucket,
                d.coverKey,
                d.coverHasCardImage === true
                  ? 'card'
                  : d.coverHasDisplayImage === true,
              )
            : null,
        episodeId: r.episode_id,
        positionMs: Number(r.position_ms ?? 0),
      };
    }),
  );
  return c.json(items);
});
publicApi.put('/me/favorites/:id', async (c) => {
  const id = uuid.parse(c.req.param('id'));
  const input = z
    .object({ favorite: z.boolean() })
    .strict()
    .parse(await c.req.json());
  if (input.favorite) {
    const [row] = await query(
      `INSERT INTO favorites(user_id,drama_id) SELECT $1,id FROM dramas WHERE id=$2 AND status='published' ON CONFLICT DO NOTHING RETURNING drama_id`,
      [c.get('userId'), id],
    );
    if (!row) {
      const d = await repo.dramaById(id);
      if (!d || d.status !== 'published')
        throw new ApiError(404, 'NOT_FOUND', '剧目暂不可用');
    }
  } else
    await query('DELETE FROM favorites WHERE user_id=$1 AND drama_id=$2', [
      c.get('userId'),
      id,
    ]);
  return c.json({ ok: true });
});
publicApi.get('/me/history', async (c) => {
  const rows = await query<{
    id: string;
    title: string;
    episodeId: string;
    episodeNo: number;
    positionMs: number;
    durationMs: number | null;
    updatedAt: string;
    coverAssetId: string | null;
    bucket: string | null;
    objectKey: string | null;
    hasCardImage: boolean | null;
    hasDisplayImage: boolean | null;
  }>(
    `SELECT d.id,d.title,e.id AS "episodeId",e.episode_no AS "episodeNo",w.position_ms::float8 AS "positionMs",m.duration_ms::float8 AS "durationMs",(to_jsonb(w.updated_at)#>>'{}') AS "updatedAt",d.cover_asset_id AS "coverAssetId",a.bucket,a.object_key AS "objectKey",a.has_card_image AS "hasCardImage",a.has_display_image AS "hasDisplayImage" FROM watch_progress w JOIN dramas d ON d.id=w.drama_id JOIN episodes e ON e.id=w.episode_id LEFT JOIN media_outputs m ON m.media_version_id=e.active_media_version_id AND m.format='hls' LEFT JOIN operation_assets a ON a.id=d.cover_asset_id WHERE w.user_id=$1 AND e.deleted_at IS NULL AND d.status='published' ORDER BY w.updated_at DESC,d.id LIMIT 100`,
    [c.get('userId')],
  );
  return c.json(
    await Promise.all(
      rows.map(
        async ({
          coverAssetId,
          bucket,
          objectKey,
          hasCardImage,
          hasDisplayImage,
          ...r
        }) => ({
          ...r,
          coverUrl:
            coverAssetId && bucket && objectKey
              ? await assetUrl(
                  coverAssetId,
                  bucket,
                  objectKey,
                  hasCardImage === true ? 'card' : hasDisplayImage === true,
                )
              : null,
        }),
      ),
    ),
  );
});
publicApi.post('/me/playback/:id', async (c) => {
  const id = uuid.parse(c.req.param('id'));
  if (!(await rateLimit('play:' + c.get('userId'), 60, 60)))
    throw new ApiError(429, 'PLAY_LIMIT', '切集过于频繁');
  return c.json(
    await createPlayback(
      c.get('identity'),
      c.req.header('authorization') ?? '',
      id,
      c.req.query('peer') === 'android',
    ),
  );
});
publicApi.post('/me/protected-playback/:id', async (c) => {
  if (!(await rateLimit('play:' + c.get('userId'), 60, 60)))
    throw new ApiError(429, 'PLAY_LIMIT', '切集过于频繁');
  const { strictBridge, ...proof } = actionProof
    .extend({ strictBridge: z.literal(true).optional() })
    .parse(await c.req.json());
  return c.json(
    await protectedPlayback(
      c.get('identity'),
      uuid.parse(c.req.param('id')),
      proof,
      strictBridge,
    ),
  );
});
publicApi.post('/me/protected-playback-sessions/:id/renew', async (c) => {
  const id = uuid.parse(c.req.param('id'));
  await rateLimit(
    'play:renew:' + id,
    Number(process.env.PLAYBACK_RENEW_PER_MINUTE ?? 6),
    60,
  );
  const { strictBridge, ...proof } = actionProof
    .extend({ strictBridge: z.literal(true).optional() })
    .parse(await c.req.json());
  return c.json(
    await renewProtectedPlayback(c.get('identity'), id, proof, strictBridge),
  );
});
publicApi.post('/me/playback-sessions/:id/renew', async (c) => {
  const id = uuid.parse(c.req.param('id'));
  await rateLimit(
    'play:renew:' + id,
    Number(process.env.PLAYBACK_RENEW_PER_MINUTE ?? 6),
    60,
  );
  return c.json(
    await renewPlayback(
      c.get('identity'),
      c.req.header('authorization') ?? '',
      id,
    ),
  );
});
publicApi.delete('/me/playback-sessions/:id', async (c) => {
  await releasePlayback(
    c.get('identity'),
    c.req.header('authorization') ?? '',
    uuid.parse(c.req.param('id')),
  );
  return c.json({ ok: true });
});
publicApi.put('/me/progress', async (c) => {
  const v = z
    .object({
      playbackSessionId: uuid,
      eventSequence: z.number().int().min(0).max(2147483647),
      positionMs: z.number().int().min(0).max(7200000),
    })
    .strict()
    .parse(await c.req.json());
  const [row] = await query(
    `INSERT INTO watch_progress(user_id,drama_id,episode_id,position_ms,playback_session_id,event_sequence,session_started_at) SELECT $1,e.drama_id,e.id,LEAST($3,o.duration_ms),s.id,$4,s.created_at FROM playback_sessions s JOIN episodes e ON e.id=s.episode_id JOIN media_outputs o ON o.media_version_id=e.active_media_version_id AND o.format='hls' WHERE s.id=$2 AND s.user_id=$1 AND s.trial_id IS NULL AND e.deleted_at IS NULL AND s.expires_at>now() AND s.revoked_at IS NULL ON CONFLICT(user_id,drama_id) DO UPDATE SET episode_id=EXCLUDED.episode_id,position_ms=EXCLUDED.position_ms,playback_session_id=EXCLUDED.playback_session_id,event_sequence=EXCLUDED.event_sequence,session_started_at=EXCLUDED.session_started_at,updated_at=now() WHERE (watch_progress.playback_session_id=EXCLUDED.playback_session_id AND watch_progress.event_sequence<EXCLUDED.event_sequence) OR watch_progress.session_started_at<EXCLUDED.session_started_at RETURNING user_id`,
    [c.get('userId'), v.playbackSessionId, v.positionMs, v.eventSequence],
  );
  return c.json({ accepted: Boolean(row) });
});
publicApi.post('/me/events', async (c) => {
  const events = playbackEventBatch.parse(await c.req.json());
  await repo.recordPlaybackEvents(c.get('userId'), events);
  return c.json({ ok: true });
});

publicApi.delete('/me/history/:id', async (c) =>
  c.json(await removeHistory(c.get('userId'), uuid.parse(c.req.param('id')))),
);
