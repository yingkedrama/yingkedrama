// Native client DTOs remain free of Node.js and validation-library runtime dependencies.
export type Drama = {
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
export type DramaPage = { items: Drama[]; nextCursor: string | null };
export type Detail = { drama: Drama; episodes: Episode[] };
export type LibraryItem = {
  id: string;
  title: string;
  coverUrl: string | null;
  episodeId: string | null;
  positionMs: number;
  categoryName: string | null;
};
export type HistoryItem = {
  id: string;
  title: string;
  coverUrl: string | null;
  episodeId: string;
  episodeNo: number;
  positionMs: number;
  updatedAt: string;
};
export type Playback = {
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
  id: string;
  title: string;
  coverUrl: string | null;
  wholeDrama: boolean;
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
};
export type DiscussionPost = {
  id: string;
  displayName: string;
  body: string;
  sequence: string | null;
  createdAt: string;
};
export type CommentPage = CursorPage<DiscussionPost> & {
  dramaId: string;
  creatorId: string | null;
  creatorName: string | null;
  liked: boolean;
  following: boolean;
};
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
