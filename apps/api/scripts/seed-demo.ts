import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { query, pool } from '@shortvideo/database';
import { env, connectRuntime, closeRuntime } from '@shortvideo/runtime';
import type { Actor } from '@shortvideo/contracts';
import * as content from '../src/services/content';
import * as uploads from '../src/services/uploads';
import * as repo from '../src/repositories/content';
if (
  env.NODE_ENV === 'production' ||
  !['localhost', '127.0.0.1'].includes(new URL(env.S3_ENDPOINT).hostname)
)
  throw new Error('Demo seeding is limited to local development storage.');
const actor: Actor = {
  id: 'system_admin',
  username: env.ADMIN_USERNAME,
  role: 'system_admin',
  permissions: [],
};
const requestId = 'demo-' + randomUUID();
const dir = await mkdtemp(join(tmpdir(), 'yingke-demo-'));
async function upload(
  bytes: Uint8Array,
  name: string,
  mimeType: 'image/jpeg' | 'video/mp4',
  episodeId?: string,
) {
  const kind = mimeType === 'video/mp4' ? 'video' : 'image';
  const t = await uploads.ticket(actor, requestId, randomUUID(), {
    kind,
    name,
    mimeType,
    sizeBytes: bytes.length,
    ...(episodeId ? { episodeId } : {}),
  });
  let parts: { partNumber: number; etag: string }[] = [];
  if (t.url) {
    const response = await fetch(t.url, {
      method: 'PUT',
      body: Buffer.from(bytes),
      headers: { 'Content-Type': mimeType },
    });
    if (!response.ok) throw new Error('Demo image upload failed.');
  } else
    for (let i = 0; i < t.partCount; i++) {
      const { url } = await uploads.part(actor, t.id, i + 1);
      const response = await fetch(url, {
        method: 'PUT',
        body: Buffer.from(
          bytes.slice(i * t.chunkBytes, (i + 1) * t.chunkBytes),
        ),
      });
      if (!response.ok) throw new Error('Demo video upload failed.');
      parts.push({
        partNumber: i + 1,
        etag: response.headers.get('etag') ?? '',
      });
    }
  return uploads.complete(actor, requestId, t.id, randomUUID(), { parts });
}
try {
  await connectRuntime();
  const demoCreatorId = '9babf366-7b63-47df-abe1-f7fbc8a40661';
  await query(
    `INSERT INTO users(id,display_name,account_kind,creator_enabled)
     VALUES($1,'内部演示创作者','registered',true) ON CONFLICT(id) DO NOTHING`,
    [demoCreatorId],
  );
  const definitions = [
    {
      title: '长夜微光',
      asset: 'night',
      category: '都市悬疑',
      slug: 'urban',
      color: '0x12617b',
      summary: '当秘密苏醒，谁会成为那束光？',
    },
    {
      title: '偏偏心动',
      asset: 'heart',
      category: '甜宠',
      slug: 'romance',
      color: '0xc57576',
      summary: '一次意外相遇，开启心动的下一幕。',
    },
    {
      title: '重逢时分',
      asset: 'return',
      category: '情感治愈',
      slug: 'healing',
      color: '0x536e62',
      summary: '走过漫长旅程，终于和自己重逢。',
    },
    {
      title: '春日来信',
      asset: 'spring',
      category: '青春成长',
      slug: 'youth',
      color: '0x776177',
      summary: '来自春天的一封信，写着未完的故事。',
    },
  ];
  for (const [i, d] of definitions.entries()) {
    await query(
      `INSERT INTO categories(slug,name,sort_order) VALUES($1,$2,$3) ON CONFLICT(slug) DO NOTHING`,
      [d.slug, d.category, i],
    );
    const cat = (
      await query<{ id: string }>('SELECT id FROM categories WHERE slug=$1', [
        d.slug,
      ])
    )[0];
    if (!cat) throw new Error('Missing category');
    let drama = (
      await query<{ id: string }>(
        `SELECT id FROM dramas WHERE title=$1 AND summary LIKE '%内部演示素材%' LIMIT 1`,
        [d.title],
      )
    )[0];
    if (!drama) {
      const cover = await upload(
        await sharp(
          await readFile(
            new URL(
              '../../../docs/design/assets/' + d.asset + '.jpg',
              import.meta.url,
            ),
          ),
        )
          .resize(1080, 1440)
          .jpeg()
          .toBuffer(),
        d.title + '-封面.jpg',
        'image/jpeg',
      );
      drama = await content.createDrama(actor, requestId, randomUUID(), {
        title: d.title,
        summary:
          d.summary +
          '\n内部演示素材：视频为生成的测试图形与测试音，非正式剧集。',
        categoryId: cat.id,
        coverAssetId: cover.assetId,
        creatorUserId: demoCreatorId,
      });
    } else {
      const current = await repo.adminDramaById(drama.id);
      if (current && !current.creatorUserId)
        await content.updateDrama(
          actor,
          requestId,
          current.id,
          current.rowVersion,
          {
            title: current.title,
            summary: current.summary,
            categoryId: current.categoryId,
            coverAssetId: current.coverAssetId,
            creatorUserId: demoCreatorId,
          },
        );
    }
    for (let no = 1; no <= 2; no++) {
      let ep = (await repo.episodes(drama.id)).find((e) => e.episodeNo === no);
      if (!ep) {
        await content.createEpisode(actor, requestId, drama.id, randomUUID(), {
          episodeNo: no,
          title: no === 1 ? '故事的开始' : '未完的下一幕',
        });
        ep = (await repo.episodes(drama.id)).find((e) => e.episodeNo === no);
      }
      if (!ep) throw new Error('Missing episode');
      if (ep.status === 'published') continue;
      if (!ep.candidateVersionId || ep.versionStatus === 'failed') {
        const path = join(dir, `fixture-${i}-${no}.mp4`);
        await promisify(execFile)(env.FFMPEG_PATH, [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          `color=c=${d.color}:s=360x640:r=24:d=8`,
          '-f',
          'lavfi',
          '-i',
          `sine=frequency=${440 + i * 80}:duration=8`,
          '-vf',
          'drawgrid=width=90:height=160:thickness=1:color=white@0.2',
          '-c:v',
          'libx264',
          '-threads',
          '2',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-shortest',
          path,
        ]);
        await upload(
          await readFile(path),
          d.title + `-第${no}集-演示.mp4`,
          'video/mp4',
          ep.id,
        );
      }
      for (let tries = 0; tries < 90; tries++) {
        ep = (await repo.episodes(drama.id)).find((e) => e.episodeNo === no);
        if (ep?.versionStatus === 'ready') break;
        if (ep?.versionStatus === 'failed')
          throw new Error(
            'Demo transcoding failed; inspect upload processing.',
          );
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (!ep?.candidateVersionId || ep.versionStatus !== 'ready')
        throw new Error('Start pnpm dev:worker and retry seed:demo.');
      await content.publishEpisode(actor, requestId, ep.id, randomUUID(), {
        rowVersion: ep.rowVersion,
        versionId: ep.candidateVersionId,
        checks: [true, true, true, true],
        note: '内部生成测试片：已通过探测与真实转码，仅用于开发验证。',
      });
    }
    console.log('Demo ready: ' + d.title);
  }
  const demos = await query<{
    id: string;
    cover_asset_id: string;
    title: string;
  }>(
    `SELECT id,cover_asset_id,title FROM dramas WHERE summary LIKE '%内部演示素材%' AND status='published' ORDER BY title LIMIT 4`,
  );
  const first = demos.find((d) => d.title === '长夜微光');
  if (first) {
    const exists = await query(
      `SELECT id FROM banners WHERE title='好故事，即刻入戏' AND target_drama_id=$1`,
      [first.id],
    );
    if (!exists.length)
      await content.saveBanner(actor, requestId, null, null, {
        title: '好故事，即刻入戏',
        imageAssetId: first.cover_asset_id,
        targetDramaId: first.id,
        placement: 'home',
        sortOrder: 0,
        startsAt: null,
        endsAt: null,
        status: 'enabled',
      });
  }
  const slot = (await repo.recommendations())[0];
  if (slot)
    await content.saveRecommendation(actor, requestId, slot.id, {
      title: '为你精选',
      enabled: true,
      dramaIds: demos.map((d) => d.id),
      rowVersion: slot.rowVersion,
    });
  console.log(
    'Local demo seeded through upload, worker processing and publication.',
  );
} finally {
  await rm(dir, { recursive: true, force: true });
  await closeRuntime();
  await pool.end();
}
