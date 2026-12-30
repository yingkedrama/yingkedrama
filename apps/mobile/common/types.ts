// Native client DTOs remain free of Node.js and validation-library runtime dependencies.
export type Drama = {
  featuredCoverUrl?: string | null;
  id: string;
  title: string;
  summary: string;
  categoryId: string | null;
  categoryName: string | null;
  coverUrl: string | null;
  episodeCount: number;
  publishedCount: number;
  seriesStatus?: 'ongoing' | 'completed';
};
export type Episode = {
  trialSeconds?: number;
  coverUrl?: string | null;
  devicePlaybackRequired?: boolean;
  accessPolicy: 'free' | 'paid';
  id: string;
  dramaId: string;
  episodeNo: number;
  title: string;
  durationMs: number | null;
};
export type Category = { id: string; name: string; slug: string };
export type Banner = {
  id: string;
  title: string;
  imageUrl: string | null;
  targetDramaId: string;
};
export type Slot = { id: string; title: string; dramaIds: string[] };
export type Home = { dramas: Drama[]; banners: Banner[]; slots: Slot[] };
export type CreatorMatch = Pick<
  PublicCreator,
  'id' | 'name' | 'avatarId' | 'followers' | 'workCount'
>;
export type DramaPage = {
  items: Drama[];
  nextCursor: string | null;
  creators?: CreatorMatch[];
};
export type CastMember = {
  id: string;
  introduction?: string;
  relatedDramas?: { id: string; title: string }[];
  characterName: string;
  imageUrl: string | null;
};
export type Detail = { drama: Drama; episodes: Episode[]; cast?: CastMember[] };
export type SeriesStatus = 'ongoing' | 'completed';
export type SeriesFilter = 'all' | SeriesStatus;
export type LibraryItem = {
  seriesStatus?: SeriesStatus;
  publishedCount?: number;
  id: string;
  title: string;
  coverUrl: string | null;
  episodeId: string | null;
  positionMs: number;
  categoryName: string | null;
};
export type HistoryItem = {
  durationMs?: number | null;
  id: string;
  title: string;
  coverUrl: string | null;
  episodeId: string;
  episodeNo: number;
  positionMs: number;
  updatedAt: string;
};
export type PlaybackQuality = '480p' | '720p';
export type Playback = {
  trialSeconds?: number;
  qualities?: PlaybackQuality[];
  adaptive?: boolean;
  videoWidth?: number;
  videoHeight?: number;
  mediaLease?: string;
  p2p?: 'free' | 'paid';
  p2pStrict?: boolean;
  protocol: 'hls';
  renewAfterSeconds: number;
  url: string;
  expiresAt: string;
  versionId: string;
  episodeId: string;
  durationMs: number;
  playbackSessionId: string;
  positionMs: number;
};
export type PlaybackPerformance = {
  startupMs?: number;
  authorizationMs?: number;
  sourceToFrameMs?: number;
  bufferMs?: number;
  network?: 'wifi' | 'cellular' | 'other';
  quality?: 'auto' | PlaybackQuality;
};
export type CreatorSale = { currency: string; netMinor: string };
export type CreatorWork = {
  id: string;
  title: string;
  boundAt: string;
  plays: number;
  viewers: number;
  previousPlays: number;
  previousViewers: number;
  previousComplete: boolean;
  favorites: number;
  sales: CreatorSale[];
};
export type CreatorWorksPage = {
  items: CreatorWork[];
  nextCursor: string | null;
};

export type CursorPage<T> = { items: T[]; nextCursor: string | null };
export type FeedItem = {
  id: string;
  title: string;
  summary: string;
  categoryName: string | null;
  coverUrl: string | null;
  episodeId: string;
  episodeNo: number;
};
export type PurchasedItem = {
  seriesStatus?: SeriesStatus;
  categoryName?: string | null;
  id: string;
  title: string;
  coverUrl: string | null;
  wholeDrama: boolean;
  episodeNo?: number | null;
  publishedCount?: number;
  episodeCount: number;
  episodeId: string | null;
  positionMs: number;
};
export type FanKind = 'drama' | 'creator';
export type FanSubject = {
  id: string;
  kind: FanKind;
  title: string;
  summary: string;
  coverUrl: string | null;
  following: boolean;
  joined: boolean;
  memberCount: number;
  representativeTitle?: string | null;
  categoryName?: string | null;
  avatarId?: string | null;
};
export type DiscussionPost = {
  id: string;
  displayName: string;
  body: string;
  sequence: string | null;
  liked?: boolean;
  likeCount?: number;
  createdAt: string;
};
export type CommentPage = CursorPage<DiscussionPost> & {
  dramaId: string;
  creatorId: string | null;
  creatorName: string | null;
  liked: boolean;
  following: boolean;
  likeCount?: number;
  commentCount?: number;
};
export type LikeState = { liked: boolean; likeCount?: number };
export type CommentReceipt = DiscussionPost & { commentCount?: number };
export type CreatorApplication = {
  id: string;
  displayName: string;
  contact: string;
  introduction: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewNote: string;
  createdAt: string;
};
export type SupportTicket = {
  id: string;
  status: 'open' | 'answered' | 'closed';
  preview: string;
  updatedAt: string;
};
export type SupportMessage = {
  id: string;
  role: 'user' | 'operator';
  body: string;
  createdAt: string;
};

export type CreatorOverview = {
  totalPlays?: number;
  workCount: number;
  plays: number;
  viewers: number;
  favorites: number;
  sales: CreatorSale[];
};
export type InboxKind = 'comment' | 'like' | 'follow' | 'notice';
export type InboxCounts = {
  comment: number;
  like: number;
  follow: number;
  notice: number;
};
export type InboxItem = {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  unread: boolean;
  dramaId: string | null;
  episodeId: string | null;
  creatorId: string | null;
  groupId: string | null;
  groupKind: FanKind | null;
  section: 'episode' | 'system' | null;
};
export type PublicCreator = {
  backgroundId?: string | null;
  id: string;
  avatarId?: string | null;
  name: string;
  introduction: string;
  followers: number;
  workCount: number;
  following: boolean;
  works: {
    id: string;
    title: string;
    coverUrl: string | null;
    featuredCoverUrl?: string | null;
    publishedCount: number;
  }[];
  nextCursor: string | null;
};

export type RankingKind = 'popular' | 'new' | 'cp';
export type RankingItem = {
  id: string;
  title: string;
  dramaTitle: string;
  coverUrl: string | null;
  categoryName: string | null;
  seriesStatus: SeriesStatus;
  publishedCount: number;
  score: number;
  cpMonth?: string;
  cpAvatars?: { name: string; url: string | null }[];
};
export type CpVoteReceipt = {
  id: string;
  month: string;
  balance: number;
  score: number;
};
export type CpResult = {
  month: string;
  winners: {
    dramaId: string;
    dramaTitle: string;
    rank: number;
    score: number;
  }[];
};
export type CheckinState = {
  rewardDate: string;
  claimedToday: boolean;
  cycleDay: number;
  reward: number;
  rewardSchedule: number[];
  balance: number;
};

export type CircleReceipt = { id: string; balance: number };
export type CircleLedger = {
  balance: number;
  claimedToday: boolean;
  items: { id: string; label: string; delta: number; createdAt: string }[];
};
export type Guardian = { name: string; count: number };
export type CreatorUpdate = {
  dramaId?: string;
  manual?: boolean;
  total?: number;
  id: string;
  title: string;
  coverUrl: string | null;
  episodeId: string;
  episodeNo: number;
  categoryName: string | null;
  body: string;
  createdAt: string;
  commentCount: number;
  likeCount: number;
  liked: boolean;
};
export type DramaReview = DiscussionPost & {
  episodeId: string;
  episodeNo: number;
};
export type ReviewPage = {
  creatorId: string | null;
  followers: number;
  commentCount: number;
  score: number | null;
  myScore: number | null;
  items: DramaReview[];
  popular: DramaReview[];
  nextCursor: string | null;
};

export type PublicationReply = {
  id: string;
  body: string;
  name: string;
  createdAt: string;
};
