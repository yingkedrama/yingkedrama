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
} from './types';
const DEFAULT_BASE = productionApiBase;
let creating: Promise<string> | null = null;
let authGeneration = 0;
export const apiBase = () =>
  developmentBuild
    ? String(uni.getStorageSync('yingke.apiBase') || DEFAULT_BASE)
    : DEFAULT_BASE;
export function setApiBase(value: string) {
  if (!developmentBuild) throw new Error('正式版本不允许切换服务地址');
  if (!/^https?:\/\/[A-Za-z0-9.:[\]-]+(?::\d+)?\/api\/v1$/.test(value))
    throw new Error('请输入以 /api/v1 结尾的 API 地址');
  authGeneration++;
  uni.setStorageSync('yingke.apiBase', value);
  credentials.remove('yingke.device');
  credentials.remove('yingke.session');
}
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
  body: object | null,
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
      fail: () => reject(new NetworkError(0, '网络连接中断，请检查连接后重试')),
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
  body: object | null = null,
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
    if (!(e instanceof NetworkError) || e.status !== 401) throw e;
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
  body: object | null = null,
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
    deviceLabel: '映刻 App',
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
    ['bind', 'close'].includes(purpose)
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
  storeCatalog: (dramaId: string) =>
    accountRequest<NativeCatalog>('/commerce/store/catalog/' + dramaId),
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
    request<{ enabled: boolean; distribution: string; methods: string[] }>(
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
  event: (id: string, playbackSessionId: string, eventType: string) =>
    personal('/events', 'POST', [
      {
        id,
        playbackSessionId,
        eventType,
        occurredAt: new Date().toISOString(),
      },
    ]),
};
export const message = (e: unknown) =>
  e instanceof Error ? e.message : '加载失败，请重试';
export const openDrama = (id: string) =>
  uni.navigateTo({ url: '/pages/detail/index?id=' + id });
export const openPlayer = (dramaId: string, episodeId = '') =>
  uni.navigateTo({
    url: '/pages/player/index?dramaId=' + dramaId + '&episodeId=' + episodeId,
  });
export const clock = (ms: number) =>
  String(Math.floor(ms / 60000)).padStart(2, '0') +
  ':' +
  String(Math.floor(ms / 1000) % 60).padStart(2, '0');
