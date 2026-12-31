import { saveDramaCovers } from '../services/drama-covers';
import { dramaCoverSetInput } from '@shortvideo/contracts';
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import { transaction, query } from '@shortvideo/database';
import { env, rateLimit, storage } from '@shortvideo/runtime';
import { createMiddleware } from 'hono/factory';
import {
  permissions,
  uuid,
  rowVersion,
  adminDramaQuery,
  draftArchiveInput,
  playbackPerformanceDate,
  loginInput,
  operatorInput,
  operatorUpdate,
  dramaInput,
  dramaSeriesStatusInput,
  dramaAvailabilityInput,
  episodeInput,
  episodeBatchInput,
  episodeEditInput,
  episodeDeleteInput,
  episodeReturnInput,
  uploadInput,
  uploadPartBatch,
  completedParts,
  officialGroupInput,
  bannerInput,
  recommendationInput,
  creatorSearch,
  categoryInput,
  categoryPageQuery,
  transcodeQueueQuery,
} from '@shortvideo/contracts';
import type { Session, Permission } from '@shortvideo/contracts';
import { createPreview } from '../services/media';
import * as auth from '../services/auth';
import * as operators from '../repositories/auth';
import * as repo from '../repositories/content';
import { adminCreatorReport } from '../services/creators';
import { creatorOptions } from '../repositories/creators';
import * as content from '../services/content';
import * as uploads from '../services/uploads';
import { readTranscodeQueue } from '../services/transcode-queue';
import {
  uploadRelayOrigin,
  uploadRelayUrl,
  uploadRelayUrls,
} from '../services/upload-relay';
import {
  fileGrantsEnabled,
  advanceOperatorFileVersion,
} from '../services/upload-file-grants';
import { ApiError, conflict, requireRow } from '../errors';
import { randomBytes } from 'node:crypto';
import { adminCommerceRoutes } from './commerce';
import { adminVerificationSettings } from './verification-settings';
import { adminCpRanking } from './admin-cp-ranking';
import { adminCommunity } from './admin-community';
import { adminAppReleases } from './app-releases';
import type { GatewaySource } from '../adapters/payments';

export type Variables = { session: Session; requestId: string; remote: string };
export function admin(gateways: GatewaySource) {
  const admin = new Hono<{ Variables: Variables }>();
  const cookieOptions = {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'Lax' as const,
    path: '/',
    maxAge: 43200,
  };
  const id = (value: string) => uuid.parse(value);
  const writes = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
  admin.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (writes.has(c.req.method) && c.req.header('origin') !== env.ADMIN_ORIGIN)
      throw new ApiError(403, 'ORIGIN_INVALID', '请求来源不受信任');
    await next();
  });
  admin.get('/auth/csrf', (c) => {
    const token = randomBytes(32).toString('hex');
    setCookie(c, 'yk_login_csrf', token, { ...cookieOptions, maxAge: 600 });
    return c.json({ csrfToken: token });
  });
  admin.post('/auth/login', async (c) => {
    const csrf = getCookie(c, 'yk_login_csrf');
    if (!csrf) throw new ApiError(403, 'CSRF_INVALID', '请刷新登录页面');
    auth.verifyCsrf(c.req.header('x-csrf-token'), csrf);
    const input = loginInput.parse(await c.req.json());
    const result = await auth.login(
      input.username,
      input.password,
      c.get('remote'),
    );
    setCookie(c, 'yk_admin', result.token, cookieOptions);
    deleteCookie(c, 'yk_login_csrf', { path: '/' });
    return c.json(result.session);
  });
  admin.use('*', async (c, next) => {
    const session = await auth.authenticate(getCookie(c, 'yk_admin'));
    c.set('session', session);
    if (writes.has(c.req.method))
      auth.verifyCsrf(c.req.header('x-csrf-token'), session.csrfToken);
    if (!(await rateLimit('admin:' + session.actor.id, 180, 60)))
      throw new ApiError(429, 'RATE_LIMIT', '操作过于频繁，请稍后重试');
    await next();
  });
  const permit = (...required: Permission[]) =>
    createMiddleware<{ Variables: Variables }>(async (c, next) => {
      if (!required.some((p) => c.get('session').actor.permissions.includes(p)))
        throw new ApiError(403, 'FORBIDDEN', '当前账号没有此操作权限');
      await next();
    });
  // A system administrator is not an assignable operator permission.
  admin.use('/operators/*', async (c, next) => {
    if (c.get('session').actor.role !== 'system_admin')
      throw new ApiError(
        403,
        'SYSTEM_ADMIN_REQUIRED',
        '仅系统管理员可管理账号',
      );
    await next();
  });
  admin.use('/operators', async (c, next) => {
    if (c.get('session').actor.role !== 'system_admin')
      throw new ApiError(
        403,
        'SYSTEM_ADMIN_REQUIRED',
        '仅系统管理员可管理账号',
      );
    await next();
  });
  admin.route('/app-releases', adminAppReleases);
  admin.route('/community', adminCommunity);
  admin.route('/cp-rankings', adminCpRanking);
  admin.route('/verification-settings', adminVerificationSettings);
  admin.get('/session', (c) => c.json(c.get('session')));
  admin.post('/auth/logout', async (c) => {
    const token = getCookie(c, 'yk_admin');
    if (token) await auth.logout(token);
    deleteCookie(c, 'yk_admin', { path: '/' });
    return c.json({ ok: true });
  });
  admin.get('/categories', async (c) => c.json(await repo.categories()));
  admin.get('/categories/manage', permit('content:write'), async (c) => {
    const { limit, cursor } = categoryPageQuery.parse(c.req.query());
    const rows = await repo.adminCategories(limit, cursor);
    const items = rows.slice(0, limit);
    return c.json({
      items,
      nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
    });
  });
  admin.post('/categories', permit('content:write'), async (c) =>
    c.json(
      await content.createCategory(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.header('idempotency-key') ?? ''),
        categoryInput.parse(await c.req.json()),
      ),
      201,
    ),
  );
  admin.patch('/categories/:id', permit('content:write'), async (c) => {
    const { rowVersion: version, ...input } = categoryInput
      .extend({ rowVersion })
      .parse(await c.req.json());
    return c.json(
      await content.updateCategory(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')),
        version,
        input,
      ),
    );
  });
  admin.get('/overview', async (c) => c.json(await repo.overview()));
  admin.get(
    '/creators',
    permit('content:write', 'analytics:read'),
    async (c) => {
      const input = z
        .object({
          q: creatorSearch.optional(),
          cursor: uuid.optional(),
        })
        .parse(c.req.query());
      const rows = await creatorOptions(input.q ?? '', input.cursor ?? null);
      return c.json({
        items: rows.slice(0, 20),
        nextCursor: rows.length > 20 ? (rows[19]?.id ?? null) : null,
      });
    },
  );
  admin.get(
    '/dramas',
    permit(
      'content:write',
      'content:publish',
      'media:upload',
      'banner:write',
      'recommendation:write',
      'commerce:write',
    ),
    async (c) => {
      const filters = adminDramaQuery.parse(c.req.query());
      if (
        filters.view === 'recycle' &&
        !c.get('session').actor.permissions.includes('content:write')
      )
        throw new ApiError(403, 'FORBIDDEN', '查看回收站需要剧目编辑权限');
      const rows = await repo.dramas(filters);
      const more = rows.length > filters.limit;
      const items = rows.slice(0, filters.limit);
      return c.json({
        items: await Promise.all(items.map((row) => content.signDrama(row))),
        nextCursor: more ? (items.at(-1)?.id ?? null) : null,
      });
    },
  );
  admin.get(
    '/dramas/:id',
    permit(
      'content:write',
      'content:publish',
      'media:upload',
      'commerce:write',
    ),
    async (c) => {
      const row = await repo.adminDramaById(id(c.req.param('id')));
      if (!row) throw new ApiError(404, 'NOT_FOUND', '剧目不存在');
      return c.json(await content.signDramaEditor(row));
    },
  );
  admin.post('/dramas', permit('content:write'), async (c) =>
    c.json(
      await content.createDrama(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.header('idempotency-key') ?? ''),
        dramaInput.parse(await c.req.json()),
      ),
      201,
    ),
  );
  admin.post(
    '/dramas/:id/covers',
    permit('content:write'),
    permit('asset:write'),
    async (c) =>
      c.json(
        await saveDramaCovers(
          c.get('session').actor,
          c.get('requestId'),
          id(c.req.param('id')),
          id(c.req.header('idempotency-key') ?? ''),
          dramaCoverSetInput.parse(await c.req.json()),
        ),
      ),
  );
  admin.patch('/dramas/:id', permit('content:write'), async (c) => {
    const { rowVersion: version, ...input } = dramaInput
      .extend({ rowVersion })
      .parse(await c.req.json());
    return c.json(
      await content.updateDrama(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')),
        version,
        input,
      ),
    );
  });
  admin.patch('/dramas/:id/series-status', permit('content:write'), async (c) =>
    c.json(
      await content.updateDramaSeriesStatus(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')),
        dramaSeriesStatusInput.parse(await c.req.json()),
      ),
    ),
  );
  for (const action of ['archive', 'recover'] as const) {
    admin.post(`/dramas/:id/${action}`, permit('content:write'), async (c) =>
      c.json(
        await content.changeDraftArchive(
          c.get('session').actor,
          c.get('requestId'),
          id(c.req.param('id')),
          id(c.req.header('idempotency-key') ?? ''),
          draftArchiveInput.parse(await c.req.json()),
          action,
        ),
      ),
    );
  }
  admin.post('/dramas/:id/offline', permit('content:publish'), async (c) => {
    return c.json(
      await content.changeDramaAvailability(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')),
        dramaAvailabilityInput.parse(await c.req.json()).rowVersion,
        'offline',
      ),
    );
  });
  admin.post('/dramas/:id/restore', permit('content:publish'), async (c) => {
    return c.json(
      await content.changeDramaAvailability(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')),
        dramaAvailabilityInput.parse(await c.req.json()).rowVersion,
        'published',
      ),
    );
  });
  admin.get(
    '/episodes',
    permit(
      'media:upload',
      'content:write',
      'content:publish',
      'commerce:write',
    ),
    async (c) => {
      const dramaId = c.req.query('dramaId');
      if (
        !dramaId &&
        !c
          .get('session')
          .actor.permissions.some((permission) =>
            ['media:upload', 'content:write', 'content:publish'].includes(
              permission,
            ),
          )
      )
        throw new ApiError(403, 'FORBIDDEN', '请选择要查询的剧目');
      return c.json(await repo.episodes(dramaId ? id(dramaId) : null));
    },
  );
  admin.get('/reviews', permit('content:publish'), async (c) => {
    const { after, focus } = z
      .object({ after: uuid.optional(), focus: uuid.optional() })
      .strict()
      .parse(c.req.query());
    return c.json(await repo.reviewPage(after, focus));
  });
  admin.get(
    '/jobs/queue',
    permit('media:upload', 'content:write', 'content:publish'),
    async (c) => {
      const input = transcodeQueueQuery.parse(c.req.query());
      await rateLimit('admin:queue:' + c.get('session').actor.id, 30, 60);
      return c.json(await readTranscodeQueue(input));
    },
  );
  admin.get(
    '/versions/:id/preview',
    permit('media:upload', 'content:publish'),
    async (c) => {
      const versionId = id(c.req.param('id'));
      return c.json(
        await createPreview(
          c.get('session').actor,
          getCookie(c, 'yk_admin') ?? '',
          versionId,
        ),
      );
    },
  );
  admin.post('/dramas/:id/episodes', permit('content:write'), async (c) =>
    c.json(
      await content.createEpisode(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')),
        id(c.req.header('idempotency-key') ?? ''),
        episodeInput.parse(await c.req.json()),
      ),
      201,
    ),
  );
  admin.post('/dramas/:id/episodes/batch', permit('content:write'), async (c) =>
    c.json(
      await content.createEpisodeBatch(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')).toLowerCase(),
        id(c.req.header('idempotency-key') ?? ''),
        episodeBatchInput.parse(await c.req.json()),
      ),
      201,
    ),
  );
  admin.patch('/dramas/:id/episodes', permit('content:write'), async (c) =>
    c.json(
      await content.editEpisodeList(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')).toLowerCase(),
        episodeEditInput.parse(await c.req.json()),
      ),
    ),
  );
  admin.delete(
    '/dramas/:id/episodes/batch',
    permit('content:write'),
    async (c) =>
      c.json(
        await content.deleteEpisodeBatch(
          c.get('session').actor,
          c.get('requestId'),
          id(c.req.param('id')).toLowerCase(),
          id(c.req.header('idempotency-key') ?? ''),
          episodeDeleteInput.parse(await c.req.json()),
        ),
      ),
  );
  admin.post('/episodes/:id/publish', permit('content:publish'), async (c) => {
    const input = z
      .object({
        rowVersion,
        versionId: uuid.transform((value) => value.toLowerCase()),
        checks: z.array(z.boolean()).length(4),
        note: z.string().max(1000),
      })
      .strict()
      .parse(await c.req.json());
    return c.json(
      await content.publishEpisode(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')),
        id(c.req.header('idempotency-key') ?? ''),
        input,
      ),
    );
  });
  admin.post('/episodes/:id/return', permit('content:publish'), async (c) =>
    c.json(
      await content.returnEpisode(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')).toLowerCase(),
        id(c.req.header('idempotency-key') ?? ''),
        episodeReturnInput.parse(await c.req.json()),
      ),
    ),
  );
  admin.post('/jobs/:id/retry', permit('media:upload'), async (c) => {
    const jobId = id(c.req.param('id'));
    await transaction(async (db) => {
      const [j] = await query<{ media_version_id: string }>(
        `UPDATE transcode_jobs SET status='pending',max_attempts=attempts+3,attempt_token=NULL,locked_until=NULL,progress=0,error_code=NULL,error_summary=NULL,next_attempt_at=now(),updated_at=now() WHERE id=$1 AND status='failed' RETURNING media_version_id`,
        [jobId],
        db,
      );
      if (!j)
        throw new ApiError(409, 'JOB_NOT_FAILED', '只有失败的任务可以重试');
      await db.query(
        `UPDATE media_versions SET status='pending',updated_at=now() WHERE id=$1`,
        [j.media_version_id],
      );
      await operators.audit(
        db,
        c.get('session').actor,
        c.get('requestId'),
        'job.retry',
        'job',
        jobId,
      );
    });
    return c.json({ ok: true });
  });
  admin.post('/uploads', async (c) => {
    const input = uploadInput.parse(await c.req.json());
    const p = input.kind === 'image' ? 'asset:write' : 'media:upload';
    const { actor } = c.get('session');
    if (!actor.permissions.includes(p))
      throw new ApiError(403, 'FORBIDDEN', '没有该资源的上传权限');
    const sessionToken = getCookie(c, 'yk_admin') ?? '';
    const ticket = await uploads.ticket(
      actor,
      c.get('requestId'),
      id(c.req.header('idempotency-key') ?? ''),
      input,
      c.req.query('direct') === '1',
      c.req.query('checksum') === 'sha256',
      c.req.query('blobMultipart') === '1',
    );
    if (ticket.method === 'PUT' && ticket.url && !ticket.directFile)
      ticket.url =
        (await uploadRelayUrl(sessionToken, ticket.id, null)) ?? ticket.url;
    if (ticket.method === 'MULTIPART') {
      ticket.batchParts = true;
      const origin =
        !ticket.directParts &&
        c.req.query('fileGrant') === '1' &&
        fileGrantsEnabled()
          ? uploadRelayOrigin()
          : null;
      const grant = origin
        ? await uploads.authorizeFile(actor, ticket.id, sessionToken, origin)
        : null;
      if (grant) ticket.fileGrant = grant;
    }
    return c.json(ticket, 201);
  });
  admin.post('/uploads/:id/renew', permit('media:upload'), async (c) =>
    c.json(
      await uploads.renewBlobMultipart(
        c.get('session').actor,
        id(c.req.param('id')),
      ),
    ),
  );
  admin.post('/uploads/:id/parts', permit('media:upload'), async (c) => {
    const uploadId = id(c.req.param('id'));
    const { partNumbers } = uploadPartBatch.parse(await c.req.json());
    const { actor } = c.get('session');
    const upload = await uploads.videoParts(actor, uploadId, partNumbers);
    const direct =
      uploads.blobVideoParts(upload) ||
      (c.req.query('direct') === '1' &&
        uploads.directVideoParts(actor, upload));
    const relay = direct
      ? null
      : await uploadRelayUrls(
          getCookie(c, 'yk_admin') ?? '',
          uploadId,
          partNumbers,
        );
    const parts =
      relay ??
      (await Promise.all(
        partNumbers.map(async (partNumber) => ({
          partNumber,
          url: await uploads.signPart(upload, partNumber, false, direct),
        })),
      ));
    return c.json({ parts });
  });
  admin.get('/uploads/:id/parts/:part', permit('media:upload'), async (c) => {
    const { actor } = c.get('session');
    const uploadId = id(c.req.param('id'));
    const partNumber = z.coerce
      .number()
      .int()
      .min(1)
      .max(1024)
      .parse(c.req.param('part'));
    const upload = await uploads.videoParts(actor, uploadId, [partNumber]);
    const direct =
      uploads.blobVideoParts(upload) ||
      (c.req.query('direct') === '1' &&
        uploads.directVideoParts(actor, upload));
    return c.json({
      url:
        (direct
          ? null
          : await uploadRelayUrl(
              getCookie(c, 'yk_admin') ?? '',
              uploadId,
              partNumber,
            )) ?? (await uploads.signPart(upload, partNumber, false, direct)),
    });
  });
  admin.post('/uploads/:id/complete', async (c) => {
    const uploadId = id(c.req.param('id'));
    const [u] = await query<{ kind: string }>(
      'SELECT kind FROM upload_sessions WHERE id=$1',
      [uploadId],
    );
    if (!u) throw new ApiError(404, 'NOT_FOUND', '上传不存在');
    if (
      !c
        .get('session')
        .actor.permissions.includes(
          u.kind === 'image' ? 'asset:write' : 'media:upload',
        )
    )
      throw new ApiError(403, 'FORBIDDEN', '上传权限不足');
    return c.json(
      await uploads.complete(
        c.get('session').actor,
        c.get('requestId'),
        uploadId,
        id(c.req.header('idempotency-key') ?? ''),
        completedParts.parse(await c.req.json()),
      ),
    );
  });
  admin.get(
    '/assets',
    permit('asset:write', 'content:write', 'content:publish', 'banner:write'),
    async (c) =>
      c.json(await Promise.all((await repo.assets()).map(content.signAsset))),
  );
  admin.post('/assets/:id/archive', permit('asset:write'), async (c) => {
    const assetId = id(c.req.param('id'));
    const input = z
      .object({ rowVersion })
      .strict()
      .parse(await c.req.json());
    await transaction(async (db) => {
      await db.query('SELECT id FROM operation_assets WHERE id=$1 FOR UPDATE', [
        assetId,
      ]);
      const [a] = await query(
        `UPDATE operation_assets a SET status='archived',row_version=row_version+1,updated_at=now() WHERE id=$1 AND row_version=$2 AND NOT EXISTS(SELECT 1 FROM dramas WHERE cover_asset_id=a.id OR cp_cover_asset_id=a.id OR cover_source_asset_id=a.id OR ranking_cover_asset_id=a.id OR featured_cover_asset_id=a.id) AND NOT EXISTS(SELECT 1 FROM banners WHERE image_asset_id=a.id) AND NOT EXISTS(SELECT 1 FROM drama_cast WHERE image_asset_id=a.id) AND NOT EXISTS(SELECT 1 FROM episodes WHERE cover_asset_id=a.id AND (deleted_at IS NULL OR status_before_drama_archive IS NOT NULL)) RETURNING id`,
        [assetId, input.rowVersion],
        db,
      );
      if (!a)
        throw new ApiError(
          409,
          'ASSET_IN_USE',
          '素材已变化或仍被引用，请先替换引用',
        );
      await operators.audit(
        db,
        c.get('session').actor,
        c.get('requestId'),
        'asset.archive',
        'asset',
        assetId,
      );
    });
    return c.json({ ok: true });
  });
  admin.get('/official-group', permit('banner:write'), async (c) =>
    c.json(requireRow(await repo.officialGroup())),
  );
  admin.post('/official-group', permit('banner:write'), async (c) =>
    c.json(
      await content.saveOfficialGroup(
        c.get('session').actor,
        c.get('requestId'),
        officialGroupInput.parse(await c.req.json()),
      ),
    ),
  );
  admin.get('/banners', permit('banner:write'), async (c) =>
    c.json(
      await Promise.all(
        (await repo.banners()).map((row) => content.signBanner(row)),
      ),
    ),
  );
  admin.post('/banners', permit('banner:write'), async (c) =>
    c.json(
      await content.saveBanner(
        c.get('session').actor,
        c.get('requestId'),
        null,
        null,
        bannerInput.parse(await c.req.json()),
      ),
      201,
    ),
  );
  admin.patch('/banners/:id', permit('banner:write'), async (c) => {
    const { rowVersion: version, ...input } = bannerInput
      .extend({ rowVersion })
      .parse(await c.req.json());
    return c.json(
      await content.saveBanner(
        c.get('session').actor,
        c.get('requestId'),
        id(c.req.param('id')),
        version,
        input,
      ),
    );
  });
  admin.get('/recommendations', permit('recommendation:write'), async (c) =>
    c.json(await repo.recommendations()),
  );
  admin.patch(
    '/recommendations/:id',
    permit('recommendation:write'),
    async (c) =>
      c.json(
        await content.saveRecommendation(
          c.get('session').actor,
          c.get('requestId'),
          id(c.req.param('id')),
          recommendationInput.parse(await c.req.json()),
        ),
      ),
  );
  admin.get('/analytics/creators/:id', permit('analytics:read'), async (c) => {
    const actor = c.get('session').actor;
    const creatorId = id(c.req.param('id'));
    const { days, cursor } = z
      .object({ days: z.enum(['7', '14', '30']), cursor: uuid.optional() })
      .strict()
      .parse(c.req.query());
    await rateLimit('admin:creator-report:' + actor.id, 30, 60);
    return c.json(
      await adminCreatorReport(actor, creatorId, Number(days), cursor ?? null),
    );
  });
  admin.get('/analytics', permit('analytics:read'), async (c) =>
    c.json(
      await repo.analytics(
        z.coerce
          .number()
          .int()
          .min(1)
          .max(30)
          .default(7)
          .parse(c.req.query('days')),
      ),
    ),
  );
  admin.get(
    '/analytics/playback-performance',
    permit('analytics:read'),
    async (c) =>
      c.json(
        await repo.dailyPlaybackPerformance(
          playbackPerformanceDate.optional().parse(c.req.query('date')),
        ),
      ),
  );
  admin.get('/operators', async (c) => c.json(await operators.operators()));
  admin.post('/operators', async (c) => {
    const input = operatorInput.parse(await c.req.json());
    if (input.username.toLowerCase() === env.ADMIN_USERNAME.toLowerCase())
      throw new ApiError(409, 'RESERVED_USERNAME', '此账号名已保留');
    const passwordHash = await auth.hashPassword(input.password);
    const result = await transaction(async (db) => {
      const row = (
        await query<{ id: string }>(
          `INSERT INTO admin_users(username,password_hash) VALUES($1,$2) RETURNING id`,
          [input.username, passwordHash],
          db,
        )
      )[0];
      if (!row) throw new Error('Missing operator');
      await operators.grant(db, row.id, input.permissions);
      await operators.audit(
        db,
        c.get('session').actor,
        c.get('requestId'),
        'operator.create',
        'operator',
        row.id,
        { permissions: input.permissions },
      );
      return row;
    });
    return c.json(result, 201);
  });
  admin.patch('/operators/:id', async (c) => {
    const operatorId = id(c.req.param('id'));
    const input = operatorUpdate.parse(await c.req.json());
    const passwordHash = input.password
      ? await auth.hashPassword(input.password)
      : null;
    await transaction(async (db) => {
      const [row] = await query<{ version: string }>(
        `UPDATE admin_users SET status=$2,password_hash=COALESCE($3,password_hash),token_version=token_version+1,row_version=row_version+1,updated_at=now() WHERE id=$1 AND row_version=$4 RETURNING token_version::text AS version`,
        [operatorId, input.status, passwordHash, input.rowVersion],
        db,
      );
      if (!row) throw conflict();
      await operators.grant(db, operatorId, input.permissions);
      await operators.audit(
        db,
        c.get('session').actor,
        c.get('requestId'),
        'operator.update',
        'operator',
        operatorId,
        {
          status: input.status,
          permissions: input.permissions,
          passwordReset: Boolean(passwordHash),
        },
      );
      await advanceOperatorFileVersion(operatorId, row.version);
    });
    return c.json({ ok: true });
  });
  admin.get('/audit', async (c) => {
    if (c.get('session').actor.role !== 'system_admin')
      throw new ApiError(403, 'FORBIDDEN', '无权查看审计');
    return c.json(
      await query(
        'SELECT id,actor_type,action,resource_type,resource_id,changes,created_at FROM admin_audit_logs ORDER BY created_at DESC,id DESC LIMIT 100',
      ),
    );
  });

  admin.route('/commerce', adminCommerceRoutes(gateways));
  return admin;
}
