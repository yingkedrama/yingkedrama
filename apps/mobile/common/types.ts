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
