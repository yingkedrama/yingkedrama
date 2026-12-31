export * from './hulahoop';
export * from './cp-ranking';
export * from './community';
export * from './money';
export * from './product-quotes';
export * from './drama-pricing';
export * from './transcode-queue';
export * from './episode-upload';
import { z } from 'zod';
import { castInput } from './cp-ranking';
import { seriesFilter } from './community';
import {
  maxDramaEpisodes,
  maxEpisodeBatch,
  maxEpisodeNo,
} from './episode-upload';

export const permissions = [
  'media:upload',
  'content:write',
  'content:publish',
  'banner:write',
  'asset:write',
  'recommendation:write',
  'analytics:read',
  'commerce:write',
  'orders:read',
  'refunds:write',
  'users:write',
  'finance:reconcile',
  'community:moderate',
  'cp:manage',
  'support:write',
] as const;
export type Permission = (typeof permissions)[number];
export function permissionLabelsFor(
  rewardName: string,
): Record<Permission, string> {
  return {
    'cp:manage': '配置 CP 榜、调整' + rewardName + '及核定月奖',
    'community:moderate': '处理粉丝群与评论举报',
    'support:write': '处理客服工单',
    'finance:reconcile': '执行财务核对与失败重试',
    'media:upload': '上传原片与查看处理状态',
    'content:write': '创建、编辑剧目与分集，管理题材',
    'content:publish': '验收、打回、发布与上下架内容',
    'banner:write': '管理首页轮播',
    'asset:write': '上传与管理运营图片',
    'recommendation:write': '管理推荐位',
    'analytics:read': '查看运营数据',
    'commerce:write': '管理商品和价格',
    'orders:read': '查看订单与交易',
    'refunds:write': '申请和查询退款',
    'users:write': '管理用户状态与创作者身份',
  };
}
export const permissionLabels = permissionLabelsFor('彩虹圈');
export const uuid = z.uuid();
export const rowVersion = z.string().regex(/^[1-9]\d{0,17}$/);
export const contentStatus = z.enum([
  'draft',
  'review',
  'published',
  'offline',
]);
export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: uuid.optional(),
  q: z.string().max(100).default(''),
  status: contentStatus.optional(),
  categoryId: uuid.optional(),
});
export const adminDramaQuery = pageQuery.extend({
  view: z.enum(['active', 'recycle']).default('active'),
});
export const draftArchiveInput = z
  .object({
    rowVersion,
    episodeCount: z.number().int().min(0).max(maxDramaEpisodes),
  })
  .strict();
export const catalogQuery = pageQuery
  .omit({ status: true })
  .extend({
    series: seriesFilter.optional(),
    era: z.enum(['modern', 'ancient', 'fantasy']).optional(),
    plot: z.enum(['duo', 'crush', 'reunion']).optional(),
  })
  .strict();
export type CreatorMatch = Pick<
  import('./community').PublicCreator,
  'id' | 'name' | 'avatarId' | 'followers' | 'workCount'
>;
export type CatalogPage = {
  items: Drama[];
  nextCursor: string | null;
  creators?: CreatorMatch[];
};
export const dramaTitleHint =
  '剧名首尾请勿添加书名号，例如直接填写「长夜微光」。';
export function validDramaTitle(value: string) {
  return !/^[《》〈〉]|[《》〈〉]$/u.test(value.trim());
}
export const dramaInput = z
  .object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(150)
      .refine(validDramaTitle, dramaTitleHint),
    summary: z.string().max(5000).default(''),
    categoryId: uuid.nullable().default(null),
    coverAssetId: uuid.nullable().default(null),
    creatorUserId: uuid.nullable().optional(),
    cast: castInput.optional(),
    cpName: z.string().trim().min(1).max(80).nullable().optional(),
    cpCoverAssetId: uuid.nullable().optional(),
  })
  .strict();
export const dramaSeriesStatus = z.enum(['ongoing', 'completed']);
export const creatorDramaInput = dramaInput
  .pick({ title: true, summary: true, categoryId: true })
  .extend({ seriesStatus: dramaSeriesStatus.optional() });
export const creatorDramaUpdate = creatorDramaInput.extend({
  ...dramaInput.pick({ cpName: true, cpCoverAssetId: true, cast: true }).shape,
  coverAssetId: uuid.nullable(),
  rowVersion,
});
export const creatorDramaQuery = pageQuery.pick({ cursor: true }).strict();
export const creatorDramaSearch = pageQuery
  .pick({ cursor: true, q: true, status: true })
  .strict();
export const dramaSeriesStatusInput = z
  .object({ rowVersion, seriesStatus: dramaSeriesStatus })
  .strict();
export type DramaSeriesStatus = z.infer<typeof dramaSeriesStatus>;
export const categoryInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    sortOrder: z.number().int().min(0).max(2_147_483_647),
    enabled: z.boolean(),
  })
  .strict();
export const categoryPageQuery = pageQuery.pick({
  cursor: true,
  limit: true,
});
const episodeTitle = z.string().trim().min(1).max(150);
export const episodeInput = z
  .object({
    episodeNo: z.number().int().min(1).max(maxEpisodeNo),
    title: episodeTitle,
  })
  .strict();
export const creatorEpisodeEdit = z
  .object({
    rowVersion,
    title: episodeTitle,
    trialSeconds: z.number().int().min(0).max(300),
    coverAssetId: uuid.nullable(),
    scheduledAt: z.iso.datetime().nullable(),
  })
  .strict();
export const creatorEpisodeInput = episodeInput.pick({ title: true });
export const episodeReturnInput = z
  .object({
    rowVersion,
    versionId: uuid.transform((value) => value.toLowerCase()),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();
export const dramaAvailabilityInput = z.object({ rowVersion }).strict();
export interface ReturnedEpisode {
  id: string;
  dramaOffline: boolean;
}
const episodeRevision = z.object({ id: uuid, rowVersion });
const episodeUploadEntry = episodeInput.extend({
  target: episodeRevision
    .extend({ replaceMedia: z.literal(true).optional() })
    .strict()
    .nullable(),
});
export const episodeBatchInput = z.union([
  z
    .object({ titles: z.array(episodeTitle).min(1).max(maxEpisodeBatch) })
    .strict(),
  z
    .object({
      entries: z
        .array(episodeUploadEntry)
        .min(1)
        .max(maxEpisodeBatch)
        .refine(
          (rows) =>
            new Set(rows.map(({ episodeNo }) => episodeNo)).size ===
            rows.length,
          '同一批上传不能重复指定集号',
        ),
    })
    .strict(),
]);
export type EpisodeUploadEntry = z.infer<typeof episodeUploadEntry>;
const uniqueEpisodes = (rows: { id: string }[]) =>
  new Set(rows.map((row) => row.id.toLowerCase())).size === rows.length;
export const episodeEditInput = z
  .object({
    episodes: z
      .array(episodeRevision.extend({ title: episodeTitle }).strict())
      .min(1)
      .max(maxDramaEpisodes)
      .refine(uniqueEpisodes, '分集不能重复'),
  })
  .strict();
export const episodeDeleteInput = z
  .object({
    episodes: z
      .array(episodeRevision.strict())
      .min(1)
      .max(maxDramaEpisodes)
      .refine(uniqueEpisodes, '分集不能重复'),
  })
  .strict();
export type DeletedEpisodeBatch = {
  deletedCount: number;
  dramaOffline: boolean;
};
export type CreatedEpisode = { id: string; episodeNo: number };
export type CreatedEpisodeBatch = { episodes: CreatedEpisode[] };
export type EpisodeUploadTarget = CreatedEpisode & { rowVersion: string };
export type EpisodeUploadBatch = { episodes: EpisodeUploadTarget[] };
export const loginInput = z
  .object({
    username: z.string().min(1).max(64),
    password: z.string().min(1).max(128),
  })
  .strict();
export const operatorInput = z
  .object({
    username: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{2,63}$/),
    password: z.string().min(12).max(128),
    permissions: z.array(z.enum(permissions)).max(permissions.length),
  })
  .strict();
export const operatorUpdate = z
  .object({
    rowVersion,
    status: z.enum(['active', 'disabled']),
    permissions: z.array(z.enum(permissions)).max(permissions.length),
    password: z.string().min(12).max(128).optional(),
  })
  .strict();
export const maxCreatorVideoBytes = 900_000_000;
export const uploadInput = z
  .object({
    kind: z.enum(['image', 'video']),
    name: z.string().min(1).max(200),
    mimeType: z.enum([
      'image/jpeg',
      'image/png',
      'image/webp',
      'video/mp4',
      'video/quicktime',
    ]),
    sizeBytes: z.number().int().min(1).max(2_147_483_648),
    episodeId: uuid.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (
      v.kind === 'video' &&
      (!v.episodeId || !v.mimeType.startsWith('video/'))
    )
      ctx.addIssue({ code: 'custom', message: '请选择分集和支持的视频类型' });
    if (
      v.kind === 'image' &&
      (!v.mimeType.startsWith('image/') ||
        v.sizeBytes > 20_971_520 ||
        v.episodeId)
    )
      ctx.addIssue({
        code: 'custom',
        message: '图片最大 20 MB，支持 JPG / PNG / WebP',
      });
  });
export const maxUploadPartBatch = 6;
export const blobMultipartQuery = 'direct=1&checksum=sha256&blobMultipart=1';
export function wholeFileRetryDelay(
  attempt: number,
  status: number,
  retryAfter = 0,
) {
  if (attempt >= 2 || (status < 500 && ![0, 408, 429].includes(status)))
    return undefined;
  if (status === 429)
    return Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(60, retryAfter)
      : 60;
  return attempt + 1;
}
export const uploadPartBatch = z
  .object({
    partNumbers: z
      .array(z.number().int().min(1).max(684))
      .min(1)
      .max(maxUploadPartBatch)
      .refine((parts) => new Set(parts).size === parts.length, '分片不能重复'),
  })
  .strict();
export const uploadPartSha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const completedParts = z
  .object({
    episodeRowVersion: rowVersion.optional(),
    parts: z
      .array(
        z.union([
          z
            .object({
              partNumber: z.number().int().min(1).max(684),
              etag: z.string().min(1).max(200),
            })
            .strict(),
          z
            .object({
              partNumber: z.number().int().min(1).max(684),
              sha256: uploadPartSha256,
            })
            .strict(),
        ]),
      )
      .max(684)
      .default([]),
  })
  .strict();
export const bannerInput = z
  .object({
    title: z.string().trim().min(1).max(150),
    imageAssetId: uuid,
    targetDramaId: uuid,
    placement: z.enum(['home']).default('home'),
    sortOrder: z.number().int().min(0).max(999),
    startsAt: z.iso.datetime().nullable(),
    endsAt: z.iso.datetime().nullable(),
    status: z.enum(['draft', 'enabled', 'disabled']),
  })
  .strict()
  .refine((v) => !v.startsAt || !v.endsAt || v.endsAt > v.startsAt, {
    message: '结束时间须晚于开始时间',
  });
export const recommendationInput = z
  .object({
    title: z.string().trim().min(1).max(150),
    enabled: z.boolean(),
    dramaIds: z.array(uuid).max(24),
    rowVersion,
  })
  .strict();
export interface Actor {
  id: string;
  username: string;
  role: 'system_admin' | 'operator';
  permissions: Permission[];
}
export interface Session {
  actor: Actor;
  csrfToken: string;
}
export interface Category {
  id: string;
  name: string;
  slug: string;
}
export interface AdminCategory extends Category {
  sortOrder: number;
  enabled: boolean;
  rowVersion: string;
}
export interface Drama {
  featuredCoverUrl?: string | null;
  id: string;
  title: string;
  summary: string;
  categoryId: string | null;
  categoryName: string | null;
  coverAssetId: string | null;
  coverUrl: string | null;
  status: z.infer<typeof contentStatus>;
  seriesStatus: DramaSeriesStatus;
  rowVersion: string;
  episodeCount: number;
  readyCount: number;
  publishedCount: number;
  createdAt: string;
  updatedAt: string;
}
export interface DramaCoverSettings {
  coverSourceAssetId?: string | null;
  coverSourceUrl?: string | null;
  rankingCoverAssetId?: string | null;
  rankingCoverUrl?: string | null;
  featuredCoverAssetId?: string | null;
  featuredCoverUrl?: string | null;
}
export interface DramaCpSettings extends DramaCoverSettings {
  cpName: string | null;
  cpCoverAssetId: string | null;
  cpCoverUrl: string | null;
  cast?: import('./cp-ranking').CastMember[];
}
export interface AdminDrama extends Drama, DramaCpSettings {
  creatorUserId: string | null;
  creatorName: string | null;
  creatorBindingLocked: boolean;
}
export interface EpisodeReviewPage extends Page<Episode> {
  total: number;
}
export interface Episode {
  trialSeconds?: number;
  trialReady?: boolean;
  scheduledAt?: string | null;
  scheduledApproved?: boolean;
  coverAssetId?: string | null;
  coverUrl?: string | null;
  id: string;
  dramaId: string;
  dramaTitle: string;
  episodeNo: number;
  title: string;
  status: z.infer<typeof contentStatus>;
  rowVersion: string;
  mediaAssetId: string | null;
  activeMediaVersionId: string | null;
  candidateVersionId: string | null;
  versionStatus: string | null;
  jobId: string | null;
  jobStatus: string | null;
  progress: number;
  errorSummary: string | null;
  rejectionReason?: string | null;
  durationMs: number | null;
  sourceFilename?: string | null;
  accessPolicy: 'free' | 'paid';
}
export interface CreatorDramaDetail {
  drama: Drama & DramaCpSettings;
  episodes: (Pick<
    Episode,
    | 'id'
    | 'episodeNo'
    | 'title'
    | 'rowVersion'
    | 'status'
    | 'versionStatus'
    | 'jobStatus'
    | 'progress'
    | 'rejectionReason'
    | 'sourceFilename'
    | 'coverAssetId'
    | 'coverUrl'
    | 'scheduledAt'
    | 'scheduledApproved'
    | 'trialSeconds'
    | 'trialReady'
    | 'accessPolicy'
    | 'durationMs'
  > & { pendingReview: boolean; hasMedia: boolean })[];
}
export interface Asset {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: string;
  width: number;
  height: number;
  status: string;
  rowVersion: string;
  createdAt: string;
  url: string | null;
  referenceCount: number;
}
export interface Operator {
  id: string;
  username: string;
  status: 'active' | 'disabled';
  permissions: Permission[];
  rowVersion: string;
  updatedAt: string;
}
export interface Banner {
  id: string;
  title: string;
  imageAssetId: string;
  imageUrl: string | null;
  targetDramaId: string;
  dramaTitle: string;
  sortOrder: number;
  startsAt: string | null;
  endsAt: string | null;
  status: 'draft' | 'enabled' | 'disabled';
  rowVersion: string;
}
export interface Recommendation {
  id: string;
  title: string;
  enabled: boolean;
  rowVersion: string;
  dramaIds: string[];
}
export type PlaybackQuality = '480p' | '720p';
export interface Playback {
  trialSeconds?: number;
  /** Server UUID used for playback events, tracing and session-scoped release. */
  playbackSessionId: string;
  qualities?: PlaybackQuality[];
  adaptive?: boolean;
  videoWidth?: number;
  videoHeight?: number;
  mediaLease?: string;
  protocol: 'hls';
  renewAfterSeconds: number;
  url: string;
  expiresAt: string;
  episodeId: string;
  versionId: string;
  durationMs: number;
}
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
export interface Overview {
  published: number;
  review: number;
  processing: number;
  failed: number;
  drafts: number;
}
export const playbackEventBatch = z
  .array(
    z
      .object({
        id: uuid,
        playbackSessionId: uuid,
        eventType: z.enum([
          'start',
          'first_frame',
          'pause',
          'resume',
          'buffer',
          'end',
          'error',
          'switch',
        ]),
        occurredAt: z.iso.datetime(),
        performance: z
          .object({
            startupMs: z.number().int().min(0).max(300000).optional(),
            authorizationMs: z.number().int().min(0).max(300000).optional(),
            sourceToFrameMs: z.number().int().min(0).max(300000).optional(),
            bufferMs: z.number().int().min(0).max(300000).optional(),
            network: z.enum(['wifi', 'cellular', 'other']).optional(),
            quality: z.enum(['auto', '480p', '720p']).optional(),
          })
          .strict()
          .optional(),
      })
      .strict(),
  )
  .min(1)
  .max(20);
export type PlaybackEvent = z.infer<typeof playbackEventBatch>[number];
export const playbackPerformanceDate = z.iso
  .date()
  .refine((date) => !date.startsWith('0000-'));
export interface PlaybackPerformanceRow {
  network: string;
  quality: string;
  started: number;
  failed: number;
  startupP50Ms: number | null;
  startupP95Ms: number | null;
  authorizationP95Ms: number | null;
  sourceToFrameP95Ms: number | null;
  bufferEvents: number;
  bufferMs: number;
}
export interface DailyPlaybackPerformance {
  date: string;
  rows: PlaybackPerformanceRow[];
}
export interface Analytics {
  plays: number;
  viewers: number;
  completions: number;
  trend: { date: string; plays: number }[];
  ranking: { id: string; title: string; plays: number; viewers: number }[];
  playbackPerformance?: PlaybackPerformanceRow[];
}
export interface UploadTicket {
  id: string;
  method: 'PUT' | 'MULTIPART';
  url: string | null;
  chunkBytes: number;
  partCount: number;
  batchParts?: boolean;
  directParts?: boolean;
  directFile?: boolean;
  partChecksum?: 'sha256';
  blobMultipart?: BlobMultipartGrant;
  fileGrant?: { url: string; expiresAt: number };
}
export interface BlobMultipartGrant {
  url: string;
  expiresAt: number;
  serverTime: number;
}
export interface UploadPartUrl {
  partNumber: number;
  url: string;
}
export async function hashUploadPart(part: Blob) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    await part.arrayBuffer(),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}
export interface ApiErrorBody {
  error: { code: string; message: string };
  requestId: string;
}
export * from './commerce';
export * from './creators';
export * from './store';

export * from './app-releases';
export * from './verification-channels';
export * from './media-p2p';

// Legacy clients can still bind both images atomically. Omitted slots are never cleared.
const posterUpdate = z
  .object({
    rowVersion,
    sourceAssetId: uuid,
    posterAssetId: uuid,
    rankingAssetId: uuid,
    featuredAssetId: uuid.optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.posterAssetId !== v.sourceAssetId &&
      v.posterAssetId !== v.featuredAssetId &&
      v.sourceAssetId !== v.featuredAssetId &&
      v.rankingAssetId !== v.sourceAssetId &&
      v.rankingAssetId !== v.featuredAssetId,
    { message: '仅竖版封面与榜单图片可共用同一素材' },
  );
export const dramaCoverSetInput = z.union([
  posterUpdate,
  z.object({ rowVersion, featuredAssetId: uuid }).strict(),
]);
export type DramaCoverUpdate = z.infer<typeof dramaCoverSetInput>;

export const officialGroupInput = z
  .object({
    enabled: z.boolean(),
    name: z.string().trim().min(1).max(40),
    number: z
      .string()
      .trim()
      .regex(/^(?:[1-9]\d{4,11})?$/, '请填写正确的 QQ 群号'),
    url: z
      .string()
      .trim()
      .max(512)
      .regex(
        /^(?:https:\/\/(?:qm|qun)\.qq\.com\/[^\s\\]+)?$/,
        '请使用 QQ 官方邀请链接',
      ),
    revision: z.number().int().nonnegative(),
  })
  .strict()
  .refine((v) => !v.enabled || !!(v.number && v.url), {
    message: '启用前请填写群号和邀请链接',
  });
export type OfficialGroup = z.infer<typeof officialGroupInput>;
