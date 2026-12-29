import { reward } from './reward';
import { credentials } from './credentials';
import { developmentBuild, productionApiBase, webBuild } from './build-config';
import {
  attestDevice,
  knownDevice,
  openDeviceMedia,
  rememberDevice,
  renewDeviceMedia,
  signDeviceAction,
  stopAllDeviceMedia,
  setNativePeerState,
  setNativePeerToken,
  stopDeviceMedia,
} from './device-playback';
import type {
  Detail,
  DramaPage,
  Home,
  Category,
  LibraryItem,
  HistoryItem,
  Playback,
  PlaybackPerformance,
  PlaybackQuality,
  CreatorWorksPage,
  CreatorOverview,
  InboxKind,
  InboxItem,
  InboxCounts,
  PublicCreator,
  CircleLedger,
  CircleReceipt,
  Guardian,
  ReviewPage,
  CreatorUpdate,
  PublicationReply,
  CommentPage,
  CommentReceipt,
  LikeState,
  CreatorApplication,
  CursorPage,
  DiscussionPost,
  FanKind,
  FanSubject,
  FeedItem,
  PurchasedItem,
  SeriesFilter,
  CheckinState,
  RankingKind,
  RankingItem,
  CpVoteReceipt,
  CpResult,
  SupportMessage,
  SupportTicket,
} from './types';
const DEFAULT_BASE = productionApiBase;
export const maxAvatarBytes = 3 * 1024 * 1024;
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
    public retryAfter = 0,
  ) {
    super(
      code === 'CIRCLES_INSUFFICIENT'
        ? reward.name + '不足，去签到领取吧'
        : code === 'SELF_GIFT'
          ? '不能给自己送' + reward.name
          : message,
    );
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
            error?: { message?: string; code?: string; retryAfter?: number };
          } | null;
          const retryAfter = data?.error?.retryAfter ?? 0;
          reject(
            new NetworkError(
              r.statusCode,
              data?.error?.message ?? '服务暂不可用',
              data?.error?.code ?? '',
              r.statusCode === 429 &&
              Number.isSafeInteger(retryAfter) &&
              retryAfter > 0
                ? retryAfter
                : 0,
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
  hasPassword: boolean;
  creatorEnabled?: boolean;
  avatarId?: string | null;
}
export const backgroundUrl = (id: string) =>
  apiBase() + '/creator-backgrounds/' + id;
export const avatarUrl = (id: string) => apiBase() + '/avatars/' + id;

type AvatarResponse = {
  avatarId?: string;
  error?: { message?: string; code?: string };
};

function uploadAvatar(filePath: string, token: string) {
  return new Promise<{ avatarId: string }>((resolve, reject) => {
    if (!developmentBuild && !/^https:\/\/[^/]+\/api\/v1$/.test(apiBase())) {
      reject(new NetworkError(0, '正式服务必须使用 HTTPS', 'INSECURE_API'));
      return;
    }
    uni.uploadFile({
      url: apiBase() + '/auth/avatar',
      filePath,
      name: 'avatar',
      header: { Authorization: 'Bearer ' + token },
      timeout: 15000,
      success: (r) => {
        let data: AvatarResponse | null = null;
        try {
          data = JSON.parse(r.data) as AvatarResponse | null;
        } catch {
          // A proxy may return a non-JSON error response.
        }
        if (r.statusCode === 200 && data?.avatarId) {
          resolve({ avatarId: data.avatarId });
          return;
        }
        reject(
          new NetworkError(
            r.statusCode,
            data?.error?.message ??
              (r.statusCode === 413
                ? '头像图片最大 3 MB'
                : '头像上传失败，请重试'),
            data?.error?.code ?? '',
          ),
        );
      },
      fail: () => reject(new NetworkError(0, connectionErrorMessage)),
    });
  });
}
export interface AccountSession {
  verifiedDeviceId?: string;
  webSessionId?: string;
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
let refreshingToken = '';
function sameAccount(
  current: AccountSession,
  latest: AccountSession | null,
): latest is AccountSession {
  return (
    !!latest &&
    current.user.id === latest.user.id &&
    current.webSessionId === latest.webSessionId
  );
}
function saveSession(session: AccountSession) {
  credentials.set('yingke.session', JSON.stringify(session));
  credentials.remove('yingke.device');
}
function removeAccount() {
  authGeneration++;
  void stopAllDeviceMedia();
  credentials.remove('yingke.session');
  credentials.remove('yingke.device');
}
export function clearAccount(): Promise<void> {
  return credentials.serialize(async () => removeAccount());
}
function accountRequest<T>(
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET',
  body: object | string | null = null,
  idempotencyKey = '',
): Promise<T> {
  return authenticatedRequest((token) =>
    request<T>(path, method, body, token, idempotencyKey),
  );
}
async function authenticatedRequest<T>(
  send: (token: string) => Promise<T>,
): Promise<T> {
  const current = accountSession();
  if (!current) throw new NetworkError(401, '请先登录', 'ACCOUNT_REQUIRED');
  const generation = authGeneration;
  try {
    return await send(current.accessToken);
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
    if (!sameAccount(current, latest))
      throw new NetworkError(401, '登录状态已改变', 'LOGIN_REQUIRED');
    if (latest.accessToken !== current.accessToken)
      return send(latest.accessToken);
    if (!refreshing || refreshingToken !== current.refreshToken) {
      const pending = credentials
        .serialize(async () => {
          const stored = accountSession();
          if (generation !== authGeneration || !sameAccount(current, stored))
            throw new NetworkError(401, '登录状态已改变', 'LOGIN_REQUIRED');
          if (stored.refreshToken !== current.refreshToken) return stored;
          const deviceProof = current.verifiedDeviceId
            ? await proveDevice(
                current.user.id,
                current.verifiedDeviceId,
                'refresh',
                current.refreshToken,
              )
            : undefined;
          try {
            const next = await request<AccountSession>(
              '/auth/refresh',
              'POST',
              {
                refreshToken: current.refreshToken,
                ...(deviceProof ? { deviceProof } : {}),
              },
            );
            if (
              generation !== authGeneration ||
              accountSession()?.refreshToken !== current.refreshToken
            )
              throw new NetworkError(401, '登录状态已改变');
            const session = current.webSessionId
              ? { ...next, webSessionId: current.webSessionId }
              : next;
            saveSession(session);
            return session;
          } catch (error) {
            if (
              error instanceof NetworkError &&
              error.status === 401 &&
              generation === authGeneration &&
              accountSession()?.refreshToken === current.refreshToken
            )
              removeAccount();
            throw error;
          }
        })
        .finally(() => {
          if (refreshing === pending) refreshing = null;
        });
      refreshing = pending;
      refreshingToken = current.refreshToken;
    }
    const next = await refreshing;
    if (generation !== authGeneration || !sameAccount(next, accountSession()))
      throw new NetworkError(401, '登录状态已改变', 'LOGIN_REQUIRED');
    return send(next.accessToken);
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
  const email =
    'email' in body && typeof body.email === 'string'
      ? body.email.trim().toLowerCase()
      : '';
  const binding = path === 'login' && email ? knownDevice(email) : null;
  const details = {
    ...body,
    deviceLabel: '呼拉圈 App',
    ...(guest ? { guestToken: guest } : {}),
  };
  let session: AccountSession;
  const proof = binding
    ? await proveDevice(
        binding.account,
        binding.deviceId,
        'login',
        email,
      ).catch(() => undefined)
    : undefined;
  if (proof) {
    try {
      session = await request<AccountSession>('/auth/' + path, 'POST', {
        ...details,
        deviceProof: proof,
      });
    } catch (error) {
      if (
        !(error instanceof NetworkError) ||
        !['DEVICE_PROOF_REQUIRED', 'DEVICE_CHALLENGE_INVALID'].includes(
          error.code,
        )
      )
        throw error;
      session = await request<AccountSession>('/auth/' + path, 'POST', details);
    }
  } else
    session = await request<AccountSession>('/auth/' + path, 'POST', details);
  return credentials.serialize(async () => {
    if (apiBase() !== base || generation !== authGeneration)
      throw new Error('连接或登录状态已改变，请重新登录');
    if (webBuild) session = { ...session, webSessionId: clientId() };
    saveSession(session);
    return session;
  });
}
async function proveDevice(
  accountId: string,
  deviceId: string,
  purpose: string,
  context: string,
) {
  const path = '/auth/verified-devices/challenge';
  const { challenge } =
    purpose === 'login' || purpose === 'refresh'
      ? await request<{ challenge: string }>(path, 'POST', { purpose })
      : await accountRequest<{ challenge: string }>(path, 'POST', { purpose });
  return signDeviceAction(accountId, deviceId, purpose, challenge, context);
}
type Replacement = {
  replaceDeviceId?: string;
  verification: { challengeId: string; code: string };
};
let enrolling: Promise<string> | undefined;
export function bindPlaybackDevice(replacement: Replacement) {
  if (enrolling) return enrolling;
  const generation = authGeneration;
  const current = accountSession();
  if (!current) throw new NetworkError(401, '请先登录', 'ACCOUNT_REQUIRED');
  enrolling = (async () => {
    const { challenge } = await accountRequest<{ challenge: string }>(
      '/auth/verified-devices/challenge',
      'POST',
      { purpose: 'enroll' },
    );
    const attestation = await attestDevice(current.user.id, challenge);
    if (generation !== authGeneration)
      throw new NetworkError(401, '登录状态已改变');
    const { deviceId } = await accountRequest<{ deviceId: string }>(
      '/auth/verified-devices',
      'POST',
      { challenge, attestation, ...replacement },
    );
    const latest = accountSession();
    if (
      generation !== authGeneration ||
      !latest ||
      latest.user.id !== current.user.id
    )
      throw new NetworkError(401, '登录状态已改变');
    saveSession({ ...latest, verifiedDeviceId: deviceId });
    rememberDevice(latest.user.email ?? '', current.user.id, deviceId);
    return deviceId;
  })().finally(() => {
    enrolling = undefined;
  });
  return enrolling;
}
export const playbackDevices = {
  list: () =>
    accountRequest<
      { id: string; slot: number; platform: string; createdAt: string }[]
    >('/auth/verified-devices'),
  challenge: () =>
    accountRequest<{ challengeId: string }>(
      '/auth/verified-devices/contact-code',
      'POST',
      {},
    ),
  revoke: (id: string, proof: Replacement['verification']) =>
    accountRequest('/auth/verified-devices/' + id + '/revoke', 'POST', proof),
};

const protectedSessions = new Map<string, boolean>();
async function startPlayback(episodeId: string, deviceRequired = false) {
  const path = '/playback/' + episodeId;
  let preferAndroidPeer = false;
  // #ifdef APP-ANDROID
  preferAndroidPeer = !webBuild && !!accountSession()?.verifiedDeviceId;
  // #endif
  let optionalPeer = false;
  if (!deviceRequired) {
    try {
      return await personal<Playback>(
        path + (preferAndroidPeer ? '?peer=android' : ''),
        'POST',
        {},
      );
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error;
      optionalPeer =
        preferAndroidPeer && error.code === 'PEER_DEVICE_PROOF_REQUIRED';
      if (!optionalPeer && error.code !== 'DEVICE_PROOF_REQUIRED') throw error;
    }
  }
  if (webBuild)
    throw new NetworkError(
      403,
      '此分集需要在呼拉圈 App 中播放',
      'NATIVE_PLAYBACK_REQUIRED',
    );
  const current = accountSession();
  if (!current) throw new NetworkError(401, '请先登录', 'ACCOUNT_REQUIRED');
  const deviceId = current.verifiedDeviceId;
  if (!deviceId)
    throw new NetworkError(
      403,
      '请验证并绑定本机后播放',
      'DEVICE_ENROLLMENT_REQUIRED',
    );
  let strictBridge = false;
  // #ifdef APP-ANDROID
  strictBridge = true;
  // #endif
  const proof = await proveDevice(
    current.user.id,
    deviceId,
    strictBridge ? 'play-p2p' : 'play',
    episodeId,
  );
  let playback: Playback;
  try {
    playback = await accountRequest<Playback>(
      '/me/protected-playback/' + episodeId,
      'POST',
      strictBridge ? { ...proof, strictBridge: true } : proof,
    );
  } catch (error) {
    if (
      optionalPeer &&
      error instanceof NetworkError &&
      error.code === 'PEER_PLAYBACK_UNAVAILABLE'
    )
      return personal<Playback>(path, 'POST', {});
    throw error;
  }
  if (!playback.mediaLease) throw new Error('播放授权无效');
  protectedSessions.set(
    playback.playbackSessionId,
    strictBridge && playback.p2pStrict === true,
  );
  return playback;
}
async function preparePlayback(playback: Playback) {
  if (!playback.mediaLease) return playback;
  const current = accountSession();
  const generation = authGeneration;
  if (!current) throw new NetworkError(401, '请先登录', 'ACCOUNT_REQUIRED');
  const { url } = await openDeviceMedia(
    current.user.id,
    playback.playbackSessionId,
    playback.url,
    playback.mediaLease,
    Date.parse(playback.expiresAt),
    {
      strict: playback.p2pStrict === true,
      peer: playback.p2p === 'paid',
      token: playback.p2p === 'paid' ? current.accessToken : '',
      device: current.verifiedDeviceId ?? '',
    },
  );
  if (generation !== authGeneration) {
    await stopDeviceMedia(playback.playbackSessionId);
    throw new NetworkError(401, '登录状态已改变');
  }
  return { ...playback, url };
}
async function renewPlayback(id: string) {
  if (!protectedSessions.has(id))
    return personal<{ expiresAt: string }>(
      '/playback-sessions/' + id + '/renew',
      'POST',
      {},
    );
  const current = accountSession();
  if (!current?.verifiedDeviceId)
    throw new NetworkError(401, '请重新验证设备', 'DEVICE_PROOF_REQUIRED');
  const strictBridge = protectedSessions.get(id) === true;
  const proof = await proveDevice(
    current.user.id,
    current.verifiedDeviceId,
    strictBridge ? 'renew-p2p' : 'renew',
    id,
  );
  const lease = await accountRequest<{ expiresAt: string; mediaLease: string }>(
    '/me/protected-playback-sessions/' + id + '/renew',
    'POST',
    strictBridge ? { ...proof, strictBridge: true } : proof,
  );
  await renewDeviceMedia(id, lease.mediaLease, Date.parse(lease.expiresAt));
  // #ifdef APP-ANDROID
  await setNativePeerToken(id, accountSession()?.accessToken ?? '');
  // #endif
  return lease;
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
  dramaId?: string;
  episodeId?: string | null;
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
  emailChallenge: (
    identifier: string,
    purpose: 'register' | 'reset' | 'bind',
  ) => {
    const payload = { kind: 'email', identifier, purpose };
    return purpose === 'bind'
      ? accountRequest<{ challengeId: string; expiresIn: number }>(
          '/auth/challenges',
          'POST',
          payload,
        )
      : request<{ challengeId: string; expiresIn: number }>(
          '/auth/challenges',
          'POST',
          payload,
        );
  },
  closeChallenge: (identifier: string) =>
    accountRequest<{ challengeId: string; expiresIn: number }>(
      '/auth/challenges',
      'POST',
      { kind: 'email', identifier, purpose: 'close' },
    ),
  login: (email: string, password: string) =>
    acceptLogin('login', { email, password }),
  register: (
    challengeId: string,
    code: string,
    password: string,
    displayName: string,
  ) => acceptLogin('register', { challengeId, code, password, displayName }),
  reset: (challengeId: string, code: string, password: string) =>
    request('/auth/reset', 'POST', { challengeId, code, password }),
  profile: () => accountRequest<AccountProfile>('/auth/profile'),
  async replaceAvatar(filePath: string, owner: string) {
    const current = accountSession();
    const generation = authGeneration;
    if (!current || current.user.id !== owner)
      throw new NetworkError(401, '登录状态已改变', 'LOGIN_REQUIRED');
    const { avatarId } = await authenticatedRequest((token) =>
      uploadAvatar(filePath, token),
    );
    return credentials.serialize(async () => {
      const latest = accountSession();
      if (generation !== authGeneration || !sameAccount(current, latest))
        throw new NetworkError(401, '登录状态已改变', 'LOGIN_REQUIRED');
      const user: AccountProfile = { ...latest.user, avatarId };
      saveSession({ ...latest, user });
      return avatarId;
    });
  },
  name: (displayName: string) =>
    accountRequest('/auth/profile', 'PUT', { displayName }),
  bind: (challengeId: string, code: string) =>
    accountRequest('/auth/bind', 'POST', { challengeId, code }),
  password: (oldPassword: string, password: string) =>
    accountRequest('/auth/password', 'POST', { oldPassword, password }),
  sessions: () => accountRequest<SessionDevice[]>('/auth/sessions'),
  revoke: (id: string) => accountRequest('/auth/sessions/' + id, 'DELETE'),
  logout: async (all = false) => {
    const current = accountSession();
    await accountRequest(
      '/auth/' + (all ? 'logout-all' : 'logout'),
      'POST',
      {},
    );
    await credentials.serialize(async () => {
      if (current && sameAccount(current, accountSession())) removeAccount();
    });
  },
  close: async (challengeId: string, code: string) => {
    await accountRequest('/auth/close', 'POST', { challengeId, code });
    await clearAccount();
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
  pendingOrder: (dramaId: string, episodeId: string) =>
    accountRequest<{ order: ShopOrder | null }>(
      '/commerce/orders/pending?dramaId=' +
        encodeURIComponent(dramaId) +
        (episodeId ? '&episodeId=' + encodeURIComponent(episodeId) : ''),
    ),
  order: (id: string) => accountRequest<ShopOrder>('/commerce/orders/' + id),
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
    accountRequest<{ ok: boolean; order: ShopOrder }>(
      '/commerce/orders/' + id + '/cancel',
      'POST',
      {},
    ),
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
  peerState: setNativePeerState,
  officialGroup: () =>
    request<{ enabled: boolean; name: string; number: string; url: string }>(
      '/official-group',
      'GET',
      null,
    ),
  home: () => request<Home>('/home', 'GET', null),
  categories: () => request<Category[]>('/categories', 'GET', null),
  dramas: (
    q = '',
    category = '',
    cursor = '',
    series: SeriesFilter = 'all',
    era = '',
    plot = '',
  ) =>
    request<DramaPage>(
      '/dramas?limit=24&q=' +
        encodeURIComponent(q) +
        (category ? '&categoryId=' + encodeURIComponent(category) : '') +
        (series === 'all' ? '' : '&series=' + series) +
        (era ? '&era=' + encodeURIComponent(era) : '') +
        (plot ? '&plot=' + encodeURIComponent(plot) : '') +
        (cursor ? '&cursor=' + cursor : ''),
      'GET',
      null,
    ),
  detail: (id: string) => request<Detail>('/dramas/' + id, 'GET', null),
  library: (series: SeriesFilter = 'all') =>
    personal<LibraryItem[]>(
      '/library' + (series === 'all' ? '' : '?series=' + series),
    ),
  history: () => personal<HistoryItem[]>('/history'),
  removeHistory: (id: string) => personal('/history/' + id, 'DELETE', null),
  favorite: (id: string, favorite: boolean) =>
    personal('/favorites/' + id, 'PUT', { favorite }),
  playback: startPlayback,
  retryPlayback: (failure: unknown) =>
    failure instanceof NetworkError &&
    failure.status === 0 &&
    failure.code === '',
  prepareNext: (
    playback: Playback,
    episodeId: string,
    quality: PlaybackQuality,
  ) => {
    if (
      playback.mediaLease ||
      !/^https:\/\/[^/]+\/media\/[a-f0-9]{64}\/index\.m3u8$/.test(playback.url)
    )
      return;
    uni.request({
      url: playback.url.replace(
        /index\.m3u8$/,
        'prepare/' + quality + '/' + encodeURIComponent(episodeId),
      ),
      method: 'GET',
      data: undefined,
      timeout: 4000,
      header: {},
      success: () => {},
      fail: () => {},
    });
  },
  preparePlayback,
  renew: renewPlayback,
  release: (id: string) => {
    if (protectedSessions.delete(id)) void stopDeviceMedia(id);
    return personal('/playback-sessions/' + id, 'DELETE', null);
  },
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
  event: async (
    id: string,
    playbackSessionId: string,
    eventType: string,
    performance?: PlaybackPerformance,
  ) => {
    // Native uni.request accepts a JSON string, while the API expects an array.
    const body = JSON.stringify([
      {
        id,
        playbackSessionId,
        eventType,
        occurredAt: new Date().toISOString(),
        ...(performance ? { performance } : {}),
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
let playerEntry: { id: string; detail: Detail; expiresAt: number } | null =
  null;
export function takePlayerDetail(entryId: string, dramaId: string) {
  const entry = playerEntry;
  if (!entry || entry.id !== entryId) return null;
  playerEntry = null;
  return entry.expiresAt > Date.now() && entry.detail.drama.id === dramaId
    ? entry.detail
    : null;
}
export function openPlayer(
  dramaId: string,
  episodeId = '',
  detail?: Detail | null,
) {
  let url =
    '/pages/player/index?dramaId=' + dramaId + '&episodeId=' + episodeId;
  if (detail?.drama.id !== dramaId) return uni.navigateTo({ url });
  const id = clientId();
  playerEntry = { id, detail, expiresAt: Date.now() + 10000 };
  url += '&entry=' + id;
  return uni.navigateTo({
    url,
    fail: () => {
      if (playerEntry?.id === id) playerEntry = null;
    },
  });
}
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
  circles: () => accountRequest<CircleLedger>(communityBase + '/circles'),
  gift: (id: string, clientId: string) =>
    accountRequest<CircleReceipt>(
      communityBase + '/creators/' + id + '/gifts',
      'POST',
      { clientId },
    ),
  publicationReplies: (id: string, cursor = '') =>
    browse<CursorPage<PublicationReply>>(
      '/publications/' + id + '/comments',
      cursor,
    ),
  publicationReply: (id: string, clientId: string, body: string) =>
    accountRequest<{ id: string }>(
      communityBase + '/publications/' + id + '/comments',
      'POST',
      { clientId, body },
    ),
  publicationLike: (id: string, enabled: boolean) =>
    accountRequest<LikeState>(
      communityBase + '/publications/' + id + '/like',
      'PUT',
      { enabled },
    ),
  guardians: (id: string) =>
    browse<Guardian[]>('/creators/' + id + '/guardians'),
  updates: (id: string, cursor = '') =>
    browse<CursorPage<CreatorUpdate>>('/creators/' + id + '/timeline', cursor),
  reviews: (id: string, cursor = '') =>
    browse<ReviewPage>('/dramas/' + id + '/reviews', cursor),
  rate: (id: string, score: number) =>
    accountRequest<Pick<ReviewPage, 'score' | 'myScore'>>(
      communityBase + '/dramas/' + id + '/rating',
      'PUT',
      { score },
    ),
  creatorProfile: (id: string, cursor = '') =>
    browse<PublicCreator>('/creators/' + id, cursor),
  postLike: (id: string, enabled: boolean) =>
    accountRequest<LikeState>(communityBase + '/posts/' + id + '/like', 'PUT', {
      enabled,
    }),
  feed: (cursor = '') =>
    browse<CursorPage<FeedItem>>('/recommendations/episodes', cursor),
  rankings: (kind: RankingKind) =>
    request<RankingItem[]>(communityBase + '/rankings/' + kind, 'GET', null),
  cpResult: () =>
    request<CpResult | null>(
      communityBase + '/cp-rankings/result',
      'GET',
      null,
    ),
  cpVote: (id: string, month: string, clientId: string, circles: number) =>
    accountRequest<CpVoteReceipt>(
      communityBase + '/cp-rankings/' + id + '/votes',
      'POST',
      { month, clientId, circles },
    ),
  checkin: (claim = false) =>
    accountRequest<CheckinState>(
      communityBase + '/checkin',
      claim ? 'POST' : 'GET',
    ),
  liked: (cursor = '', series: SeriesFilter = 'all') =>
    accountRequest<DramaPage>(
      communityBase +
        '/likes?series=' +
        series +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    ),
  purchased: (cursor = '', series: SeriesFilter = 'all') =>
    accountRequest<CursorPage<PurchasedItem>>(
      communityBase +
        '/purchased?series=' +
        series +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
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
    accountRequest<CommentReceipt>(communityBase + '/comments/' + id, 'POST', {
      clientId,
      body,
      ...(replyTo ? { replyTo } : {}),
    }),
  like: (id: string, enabled: boolean) =>
    accountRequest<LikeState>(communityBase + '/likes/' + id, 'PUT', {
      enabled,
    }),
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

// Snapshot the same identity that owns the current playback. These headers
// are only used on the fixed API base, never handed to a peer.
export function playbackApiAccess() {
  const token = () =>
    accountSession()?.accessToken ??
    String(credentials.get('yingke.device') || '');
  return { base: apiBase(), token };
}
