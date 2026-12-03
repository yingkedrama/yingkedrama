import { credentials } from './credentials';
import { developmentBuild, productionApiBase } from './build-config';
import type {
  Detail,
  DramaPage,
  Home,
  Category,
  LibraryItem,
  HistoryItem,
  Playback,
  CreatorWorksPage,
  CreatorOverview,
  InboxKind,
  InboxItem,
  InboxCounts,
  PublicCreator,
  CommentPage,
  CreatorApplication,
  CursorPage,
  DiscussionPost,
  FanKind,
  FanSubject,
  FeedItem,
  PurchasedItem,
  SupportMessage,
  SupportTicket,
} from './types';
const DEFAULT_BASE = productionApiBase;
export const connectionErrorMessage = '网络连接中断，请检查连接后重试';
let creating: Promise<string> | null = null;
let authGeneration = 0;
// The service is selected at build time; local storage cannot redirect credentials.
export const apiBase = () => DEFAULT_BASE;
export class NetworkError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = '',
  ) {
    super(message);
  }
}
function request<T>(
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  body: object | string | null,
  token = '',
  idempotencyKey = '',
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!developmentBuild && !/^https:\/\/[^/]+\/api\/v1$/.test(apiBase())) {
      reject(new NetworkError(0, '正式服务必须使用 HTTPS', 'INSECURE_API'));
      return;
    }
    uni.request({
      url: apiBase() + path,
      method,
      data: body ?? undefined,
      timeout: 15000,
      header: {
        'Content-Type': 'application/json',
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      success: (r) => {
        if (r.statusCode >= 200 && r.statusCode < 300) resolve(r.data as T);
        else {
          const data = r.data as {
            error?: { message?: string; code?: string };
          };
          reject(
            new NetworkError(
              r.statusCode,
              data.error?.message ?? '服务暂不可用',
              data.error?.code ?? '',
            ),
          );
        }
      },
      fail: () => reject(new NetworkError(0, connectionErrorMessage)),
    });
  });
}
async function device(): Promise<string> {
  const existing = String(credentials.get('yingke.device') || '');
  if (existing) return existing;
  if (creating) return creating;
  const base = apiBase(),
    generation = authGeneration;
  creating = request<{ token: string }>('/devices', 'POST', {})
    .then((r) => {
      if (apiBase() !== base || authGeneration !== generation)
        throw new NetworkError(401, '连接或登录状态已改变');
      credentials.set('yingke.device', r.token);
      return r.token;
    })
    .finally(() => {
      creating = null;
    });
  return creating;
}
export interface AccountProfile {
  id: string;
  displayName: string;
  kind: 'registered' | 'guest';
  email: string | null;
  phone: string | null;
  hasPassword: boolean;
  creatorEnabled?: boolean;
}
export interface AccountSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  user: AccountProfile;
}
export const accountSession = (): AccountSession | null => {
  const raw = String(credentials.get('yingke.session') || '');
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AccountSession;
  } catch {
    return null;
  }
};
let refreshing: Promise<AccountSession> | null = null;
function saveSession(session: AccountSession) {
  credentials.set('yingke.session', JSON.stringify(session));
  credentials.remove('yingke.device');
}
export function clearAccount() {
  authGeneration++;
  credentials.remove('yingke.session');
  credentials.remove('yingke.device');
}
async function accountRequest<T>(
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET',
  body: object | string | null = null,
  idempotencyKey = '',
): Promise<T> {
  const current = accountSession();
  if (!current) throw new NetworkError(401, '请先登录', 'ACCOUNT_REQUIRED');
  const generation = authGeneration;
  try {
    return await request<T>(
      path,
      method,
      body,
      current.accessToken,
      idempotencyKey,
    );
  } catch (e) {
    if (
      !(e instanceof NetworkError) ||
      e.status !== 401 ||
      e.code === 'INVALID_LOGIN'
    )
      throw e;
    if (generation !== authGeneration)
      throw new NetworkError(401, '登录状态已改变', 'LOGIN_REQUIRED');
    const latest = accountSession();
    if (!latest)
      throw new NetworkError(401, '登录状态已改变', 'LOGIN_REQUIRED');
    if (latest.accessToken !== current.accessToken)
      return request<T>(path, method, body, latest.accessToken, idempotencyKey);
    if (!refreshing) {
      const pending = request<AccountSession>('/auth/refresh', 'POST', {
        refreshToken: current.refreshToken,
      })
        .then((next) => {
          if (accountSession()?.refreshToken !== current.refreshToken)
            throw new NetworkError(401, '登录状态已改变');
          saveSession(next);
          return next;
        })
        .catch((error) => {
          if (
            error instanceof NetworkError &&
            error.status === 401 &&
            accountSession()?.refreshToken === current.refreshToken
          )
            clearAccount();
          throw error;
        })
        .finally(() => {
          if (refreshing === pending) refreshing = null;
        });
      refreshing = pending;
    }
    const next = await refreshing;
    return request<T>(path, method, body, next.accessToken, idempotencyKey);
  }
}
async function personal<T>(
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET',
  body: object | string | null = null,
): Promise<T> {
  if (accountSession()) return accountRequest<T>('/me' + path, method, body);
  const generation = authGeneration;
  const token = await device();
  try {
    return await request<T>('/me' + path, method, body, token);
  } catch (e) {
    if (e instanceof NetworkError && e.status === 401) {
      if (generation !== authGeneration)
        throw new NetworkError(401, '登录状态已改变', 'LOGIN_REQUIRED');
      if (String(credentials.get('yingke.device')) === token)
        credentials.remove('yingke.device');
      return request<T>('/me' + path, method, body, await device());
    }
    throw e;
  }
}
async function acceptLogin(path: string, body: object) {
  const guest = String(credentials.get('yingke.device') || '');
  const base = apiBase(),
    generation = ++authGeneration;
  const session = await request<AccountSession>('/auth/' + path, 'POST', {
    ...body,
    deviceLabel: '呼拉圈 App',
    ...(guest ? { guestToken: guest } : {}),
  });
  if (apiBase() !== base || generation !== authGeneration)
    throw new Error('连接或登录状态已改变，请重新登录');
  saveSession(session);
  return session;
}
export interface SessionDevice {
  id: string;
  label: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
}
export interface ShopProduct {
  id: string;
  kind: 'episode' | 'drama';
  dramaId: string;
  episodeId: string | null;
  title: string;
  prices: { id: string; amountMinor: number; currency: string }[];
}
export interface ShopOrder {
  id: string;
  title: string;
  amountMinor: number;
  currency: string;
  status: string;
  createdAt: string;
  method: string;
}
export interface PayCheckout {
  kind: 'redirect' | 'wechat_app' | 'alipay_app';
  url?: string;
  payload?: Record<string, string>;
  orderInfo?: string;
}
export const account = {
  challenge: (kind: string, identifier: string, purpose: string) =>
    ['bind', 'close', 'change_phone_old', 'change_phone_new'].includes(purpose)
      ? accountRequest<{ challengeId: string; expiresIn: number }>(
          '/auth/challenges',
          'POST',
          { kind, identifier, purpose },
        )
      : request<{ challengeId: string; expiresIn: number }>(
          '/auth/challenges',
          'POST',
          { kind, identifier, purpose },
        ),
  login: (email: string, password: string) =>
    acceptLogin('login', { email, password }),
  register: (
    challengeId: string,
    code: string,
    password: string,
    displayName: string,
  ) => acceptLogin('register', { challengeId, code, password, displayName }),
  phone: (challengeId: string, code: string) =>
    acceptLogin('phone', { challengeId, code }),
  reset: (challengeId: string, code: string, password: string) =>
    request('/auth/reset', 'POST', { challengeId, code, password }),
  profile: () => accountRequest<AccountProfile>('/auth/profile'),
  name: (displayName: string) =>
    accountRequest('/auth/profile', 'PUT', { displayName }),
  bind: (challengeId: string, code: string) =>
    accountRequest('/auth/bind', 'POST', { challengeId, code }),
  changePhone: async (
    current: { challengeId: string; code: string },
    replacement: { challengeId: string; code: string },
  ) => {
    await accountRequest('/auth/phone-change', 'POST', {
      current,
      replacement,
    });
    clearAccount();
  },
  password: (oldPassword: string, password: string) =>
    accountRequest('/auth/password', 'POST', { oldPassword, password }),
  sessions: () => accountRequest<SessionDevice[]>('/auth/sessions'),
  revoke: (id: string) => accountRequest('/auth/sessions/' + id, 'DELETE'),
  logout: async (all = false) => {
    await accountRequest(
      '/auth/' + (all ? 'logout-all' : 'logout'),
      'POST',
      {},
    );
    clearAccount();
  },
  close: async (challengeId: string, code: string) => {
    await accountRequest('/auth/close', 'POST', { challengeId, code });
    clearAccount();
  },
};
export interface NativeCatalog {
  provider: string;
  accountToken: string;
  products: { skuId: string; productId: string; sku: string; title: string }[];
}
export const shop = {
  storeCatalog: (dramaId: string, provider: string) =>
    accountRequest<NativeCatalog>(
      '/commerce/store/catalog/' +
        dramaId +
        '?provider=' +
        encodeURIComponent(provider),
    ),
  storeContext: (provider: string) =>
    accountRequest<{ provider: string; accountToken: string }>(
      '/commerce/store/context/' + provider,
    ),
  storeIntent: (skuId: string, key: string) =>
    accountRequest<{
      provider: string;
      sku: string;
      intentId: string;
      accountToken: string;
    }>('/commerce/store/intents', 'POST', { skuId }, key),
  storeVerify: (provider: string, reference: string, intentId?: string) =>
    accountRequest<ShopOrder>('/commerce/store/verify', 'POST', {
      provider,
      reference,
      ...(intentId ? { intentId } : {}),
    }),
  methods: () =>
    request<{ enabled: boolean; methods: string[] }>(
      '/commerce/methods',
      'GET',
      null,
    ),
  products: (dramaId: string) =>
    request<ShopProduct[]>('/commerce/products/' + dramaId, 'GET', null),
  entitlements: (dramaId: string) =>
    accountRequest<{ wholeDrama: boolean; episodeIds: string[] }>(
      '/commerce/entitlements/' + dramaId,
    ),
  create: (productId: string, priceId: string, method: string, key: string) =>
    accountRequest<{ order: ShopOrder; checkout: PayCheckout | null }>(
      '/commerce/orders',
      'POST',
      { productId, priceId, method },
      key,
    ),
  orders: (cursor = '') =>
    accountRequest<{ items: ShopOrder[]; nextCursor: string | null }>(
      '/commerce/orders' + (cursor ? '?cursor=' + cursor : ''),
    ),
  checkout: (id: string) =>
    accountRequest<PayCheckout>(
      '/commerce/orders/' + id + '/checkout',
      'POST',
      {},
    ),
  reconcile: (id: string) =>
    accountRequest<ShopOrder>(
      '/commerce/orders/' + id + '/reconcile',
      'POST',
      {},
    ),
  cancel: (id: string) =>
    accountRequest('/commerce/orders/' + id + '/cancel', 'POST', {}),
};
export const creator = {
  overview: (days: number) =>
    accountRequest<CreatorOverview>('/creator/overview?days=' + days),
  works: (days: number, cursor: string) =>
    accountRequest<CreatorWorksPage>(
      '/creator/works?days=' +
        days +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    ),
};
export const service = {
  home: () => request<Home>('/home', 'GET', null),
  categories: () => request<Category[]>('/categories', 'GET', null),
  dramas: (q = '', category = '', cursor = '') =>
    request<DramaPage>(
      '/dramas?limit=24&q=' +
        encodeURIComponent(q) +
        (category ? '&categoryId=' + category : '') +
        (cursor ? '&cursor=' + cursor : ''),
      'GET',
      null,
    ),
  detail: (id: string) => request<Detail>('/dramas/' + id, 'GET', null),
  library: () => personal<LibraryItem[]>('/library'),
  history: () => personal<HistoryItem[]>('/history'),
  favorite: (id: string, favorite: boolean) =>
    personal('/favorites/' + id, 'PUT', { favorite }),
  playback: (episodeId: string) =>
    personal<Playback>('/playback/' + episodeId, 'POST', {}),
  renew: (id: string) =>
    personal<{ expiresAt: string }>(
      '/playback-sessions/' + id + '/renew',
      'POST',
      {},
    ),
  release: (id: string) => personal('/playback-sessions/' + id, 'DELETE', null),
  progress: (
    playbackSessionId: string,
    eventSequence: number,
    positionMs: number,
  ) =>
    personal<{ accepted: boolean }>('/progress', 'PUT', {
      playbackSessionId,
      eventSequence,
      positionMs,
    }),
  event: async (id: string, playbackSessionId: string, eventType: string) => {
    // Native uni.request accepts a JSON string, while the API expects an array.
    const body = JSON.stringify([
      {
        id,
        playbackSessionId,
        eventType,
        occurredAt: new Date().toISOString(),
      },
    ]);
    const generation = authGeneration;
    try {
      await personal('/events', 'POST', body);
    } catch (error) {
      if (
        !(error instanceof NetworkError) ||
        (error.status !== 0 && error.status < 500)
      )
        throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, 1000));
      if (generation === authGeneration)
        await personal('/events', 'POST', body);
    }
  },
};
export const message = (e: unknown) =>
  e instanceof Error ? e.message : '加载失败，请重试';
export const openDrama = (id: string) =>
  uni.navigateTo({ url: '/pages/detail/index?id=' + id });
export const openPlayer = (dramaId: string, episodeId = '') =>
  uni.navigateTo({
    url: '/pages/player/index?dramaId=' + dramaId + '&episodeId=' + episodeId,
  });
export const openEpisodeComments = (dramaId: string, episodeId: string) =>
  uni.navigateTo({
    url:
      '/pages/player/index?dramaId=' +
      dramaId +
      '&episodeId=' +
      episodeId +
      '&panel=comments',
  });
export const openPlayerPurchased = (dramaId: string, episodeId: string) =>
  uni.navigateTo({
    url:
      '/pages/player/index?dramaId=' +
      dramaId +
      '&episodeId=' +
      episodeId +
      '&mode=purchased',
  });
export const clock = (ms: number) =>
  String(Math.floor(ms / 60000)).padStart(2, '0') +
  ':' +
  String(Math.floor(ms / 1000) % 60).padStart(2, '0');

const communityBase = '/community';
const roomPath = (kind: FanKind, id: string) =>
  communityBase + '/groups/' + kind + '/' + id;
function withCursor(path: string, cursor: string) {
  return path + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '');
}
function browse<T>(path: string, cursor = '') {
  const url = withCursor(communityBase + path, cursor);
  return accountSession()
    ? accountRequest<T>(url)
    : request<T>(url, 'GET', null);
}
export const openGroup = (kind: FanKind, id: string) =>
  uni.navigateTo({ url: '/pages/fan-group/index?kind=' + kind + '&id=' + id });
export const openCreator = (id: string) =>
  uni.navigateTo({
    url: '/pages/creator-profile/index?id=' + encodeURIComponent(id),
  });
export const openLogin = () => uni.navigateTo({ url: '/pages/login/index' });

export function clientId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (part) => {
    const n = Math.floor(Math.random() * 16);
    return (part === 'x' ? n : (n & 3) | 8).toString(16);
  });
}

export const community = {
  inboxSummary: () => accountRequest<InboxCounts>(communityBase + '/inbox'),
  inbox: (kind: InboxKind, cursor = '') =>
    accountRequest<CursorPage<InboxItem>>(
      withCursor(communityBase + '/inbox/' + kind, cursor),
    ),
  readInbox: (kind: InboxKind, through: string) =>
    accountRequest(communityBase + '/inbox/' + kind + '/read', 'PUT', {
      through,
    }),
  creatorProfile: (id: string, cursor = '') =>
    browse<PublicCreator>('/creators/' + id, cursor),
  postLike: (id: string, enabled: boolean) =>
    accountRequest<{ liked: boolean }>(
      communityBase + '/posts/' + id + '/like',
      'PUT',
      { enabled },
    ),
  feed: (cursor = '') =>
    browse<CursorPage<FeedItem>>('/recommendations', cursor),
  purchased: (cursor = '') =>
    accountRequest<CursorPage<PurchasedItem>>(
      withCursor(communityBase + '/purchased', cursor),
    ),
  groups: (kind: FanKind, cursor = '') =>
    browse<CursorPage<FanSubject>>('/groups/' + kind, cursor),
  group: (kind: FanKind, id: string) =>
    browse<FanSubject>('/groups/' + kind + '/' + id),
  groupState: (
    kind: FanKind,
    id: string,
    field: 'follow' | 'membership',
    enabled: boolean,
  ) => accountRequest(roomPath(kind, id) + '/' + field, 'PUT', { enabled }),
  comments: (id: string, cursor = '') =>
    browse<CommentPage>('/comments/' + id, cursor),
  comment: (id: string, clientId: string, body: string, replyTo = '') =>
    accountRequest<DiscussionPost>(communityBase + '/comments/' + id, 'POST', {
      clientId,
      body,
      ...(replyTo ? { replyTo } : {}),
    }),
  like: (id: string, enabled: boolean) =>
    accountRequest(communityBase + '/likes/' + id, 'PUT', { enabled }),
  groupMessages: (kind: FanKind, id: string, before = '') =>
    browse<CursorPage<DiscussionPost>>(
      '/groups/' +
        kind +
        '/' +
        id +
        '/messages' +
        (before ? '?before=' + before : ''),
    ),
  groupMessage: (kind: FanKind, id: string, clientId: string, body: string) =>
    accountRequest<DiscussionPost>(roomPath(kind, id) + '/messages', 'POST', {
      clientId,
      body,
    }),
  groupEventPath: (kind: FanKind, id: string, after: string) =>
    roomPath(kind, id) + '/events?after=' + encodeURIComponent(after),
  report: (id: string, reason: string) =>
    accountRequest(communityBase + '/reports/' + id, 'POST', { reason }),
  application: async (): Promise<CreatorApplication | null> => {
    const result = await accountRequest<
      CreatorApplication | { status: 'not_submitted' } | null
    >(communityBase + '/creator-application');
    return result?.status === 'not_submitted' ? null : result;
  },
  apply: (
    clientId: string,
    displayName: string,
    contact: string,
    introduction: string,
  ) =>
    accountRequest<CreatorApplication>(
      communityBase + '/creator-application',
      'POST',
      { clientId, displayName, contact, introduction },
    ),
  tickets: (cursor = '') =>
    accountRequest<CursorPage<SupportTicket>>(
      withCursor(communityBase + '/support', cursor),
    ),
  ticket: (id: string, cursor = '') =>
    accountRequest<
      CursorPage<SupportMessage> & { status: SupportTicket['status'] }
    >(withCursor(communityBase + '/support/' + id, cursor)),
  submitFeedback: (clientId: string, body: string) =>
    accountRequest<{ id: string }>(communityBase + '/support', 'POST', {
      clientId,
      body,
    }),
  reply: (id: string, clientId: string, body: string) =>
    accountRequest<SupportMessage>(communityBase + '/support/' + id, 'POST', {
      clientId,
      body,
    }),
};

// Use the existing refresh path before reopening a stream with an expired token.
export async function streamCredential() {
  const current = accountSession();
  if (current && Date.parse(current.expiresAt) <= Date.now() + 50_000)
    await account.profile();
  return accountSession()?.accessToken ?? '';
}
