import { z } from 'zod';
import { email } from './commerce';

export const fanKind = z.enum(['drama', 'creator']);
export const contentId = z.uuid();
export const communityPage = z
  .object({ cursor: contentId.optional() })
  .strict();
export const seriesFilter = z.enum(['all', 'ongoing', 'completed']);
export const libraryPage = communityPage.extend({
  series: seriesFilter.optional(),
});
export const purchasePage = libraryPage;
export type SeriesFilter = z.infer<typeof seriesFilter>;
export const messageSequence = z.string().regex(/^(0|[1-9]\d{0,17})$/);
export const groupMessagePage = z
  .object({
    before: messageSequence.optional(),
    after: messageSequence.optional(),
  })
  .strict()
  .refine((input) => !(input.before && input.after));
export const toggleInput = z.object({ enabled: z.boolean() }).strict();
export const discussionInput = z
  .object({
    clientId: contentId,
    body: z.string().trim().min(1).max(500),
    replyTo: contentId.optional(),
  })
  .strict();
export const reportInput = z
  .object({ reason: z.string().trim().min(1).max(240) })
  .strict();
export const reportDecision = z.object({ hide: z.boolean() }).strict();
export const supportInput = z
  .object({
    clientId: contentId,
    body: z.string().trim().min(1).max(1000),
  })
  .strict();
export const creatorApplicationInput = z
  .object({
    clientId: contentId,
    displayName: z.string().trim().min(1).max(60),
    contact: z.string().trim().max(160).pipe(email),
    introduction: z.string().trim().max(1000).default(''),
  })
  .strict();
export const creatorDecision = z.discriminatedUnion('approve', [
  z.object({ approve: z.literal(true) }).strict(),
  z
    .object({
      approve: z.literal(false),
      note: z.string().trim().min(1).max(500),
    })
    .strict(),
]);

export type FanKind = z.infer<typeof fanKind>;
export type DiscussionInput = z.infer<typeof discussionInput>;
export type SupportInput = z.infer<typeof supportInput>;
export type CreatorApplicationInput = z.infer<typeof creatorApplicationInput>;
export type CreatorDecision = z.infer<typeof creatorDecision>;

export interface DiscussionPost {
  id: string;
  displayName: string;
  body: string;
  sequence: string | null;
  liked?: boolean;
  likeCount?: number;
  createdAt: string;
}

export interface LikeState {
  liked: boolean;
  likeCount: number;
}

export interface CommentPage extends LikeState {
  dramaId: string;
  creatorId: string | null;
  creatorName: string | null;
  following: boolean;
  commentCount: number;
  items: DiscussionPost[];
  nextCursor: string | null;
}

export type CommentReceipt = DiscussionPost & { commentCount: number };

export interface FanSubject {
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
}

export interface CreatorApplication {
  id: string;
  displayName: string;
  contact: string;
  introduction: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewNote: string;
  createdAt: string;
}

export type CreatorApplicationState =
  | CreatorApplication
  | { status: 'not_submitted' };

export interface SupportTicket {
  id: string;
  status: 'open' | 'answered' | 'closed';
  preview: string;
  updatedAt: string;
}

export interface SupportMessage {
  id: string;
  role: 'user' | 'operator';
  body: string;
  createdAt: string;
}

export interface DiscussionReport {
  id: string;
  postId: string;
  body: string;
  reason: string;
  createdAt: string;
}

export const inboxKind = z.enum(['comment', 'like', 'follow', 'notice']);
export const inboxCursor = z
  .string()
  .max(64)
  .refine((value) => {
    const parts = value.split('_');
    return (
      parts.length === 2 &&
      z.iso.datetime({ precision: 6 }).safeParse(parts[0]).success &&
      contentId.safeParse(parts[1]).success
    );
  });
export const inboxPage = z.object({ cursor: inboxCursor.optional() }).strict();
export const inboxRead = z.object({ through: z.iso.datetime() }).strict();
export type InboxKind = z.infer<typeof inboxKind>;
export interface InboxItem {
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
}
export interface PublicCreator {
  backgroundId?: string | null;
  id: string;
  avatarId: string | null;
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
}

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
export const giftInput = z.object({ clientId: contentId }).strict();
export const ratingInput = z
  .object({ score: z.number().int().min(1).max(10) })
  .strict();

export const publicationInput = z
  .object({
    dramaId: contentId,
    episodeNo: z.number().int().positive().nullable(),
    body: z.string().trim().min(1).max(1000),
  })
  .strict();
const revision = z.number().int().nonnegative();
export const editPublication = z.union([
  publicationInput.extend({ revision }),
  z.object({ deleted: z.literal(true), revision }).strict(),
]);
export const publicationComment = z
  .object({ clientId: contentId, body: z.string().trim().min(1).max(500) })
  .strict();
export const moderatePublication = z
  .object({ hidden: z.boolean(), revision })
  .strict();
export type PublicationInput = z.infer<typeof publicationInput>;
export type PublicationRow = {
  id: string;
  title: string;
  name: string;
  body: string;
  createdAt: string;
  revision: number;
  hidden: boolean;
  dramaId: string;
  episodeNo: number | null;
};
export type PublicationReply = {
  id: string;
  body: string;
  name: string;
  createdAt: string;
};
