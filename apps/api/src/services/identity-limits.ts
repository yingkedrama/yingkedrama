import {
  digest,
  key,
  rateLimit,
  RateLimitError,
  redis,
} from '@shortvideo/runtime';

type IdentityLimit =
  | 'identity_ip'
  | 'email_auth_ip'
  | 'email_login'
  | 'email_challenge'
  | 'email_challenge_cooldown';

export class IdentityRateLimitError extends RateLimitError {
  constructor(
    retryAfter: number,
    readonly limit: IdentityLimit,
  ) {
    super(retryAfter);
  }
}

async function limit(
  name: string,
  max: number,
  seconds: number,
  reason: IdentityLimit,
) {
  try {
    await rateLimit(name, max, seconds);
  } catch (error) {
    if (error instanceof RateLimitError)
      throw new IdentityRateLimitError(error.retryAfter, reason);
    throw error;
  }
}

export function limitIdentityRequests(remote: string) {
  return limit('identity:ip:' + digest(remote), 100, 60, 'identity_ip');
}

function limitEmailAuthIp(remote: string) {
  return limit('user:ip:' + digest(remote), 40, 600, 'email_auth_ip');
}

export async function limitEmailLogin(remote: string, email: string) {
  await limitEmailAuthIp(remote);
  await limit('user:login:' + digest(email), 10, 600, 'email_login');
}

// Keep the existing send key so a cooldown set before deployment still applies.
// Only an admitted request increments the email's window or sets its cooldown.
const admitEmailChallenge = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
local cooldown = redis.call('PTTL', KEYS[2])
if count >= 8 then
  local window = redis.call('PTTL', KEYS[1])
  if window == -1 then
    window = 600000
    redis.call('PEXPIRE', KEYS[1], window)
  end
  if window >= cooldown then return {1, window} end
end
if cooldown >= 0 then return {2, cooldown} end

if redis.call('INCR', KEYS[1]) == 1 or redis.call('PTTL', KEYS[1]) == -1 then
  redis.call('EXPIRE', KEYS[1], 600)
end
redis.call('SET', KEYS[2], '1', 'EX', 60)
return {0, 0}
`;

export async function limitEmailChallenge(remote: string, email: string) {
  await limitEmailAuthIp(remote);
  const emailHash = digest(email);
  const [result, waitMs] = (await redis.eval(
    admitEmailChallenge,
    2,
    key('rate:user:challenge:' + emailHash),
    key('rate:user:send:' + emailHash),
  )) as [number, number];
  if (result !== 0)
    throw new IdentityRateLimitError(
      Math.max(1, Math.ceil(waitMs / 1000)),
      result === 1 ? 'email_challenge' : 'email_challenge_cooldown',
    );
}
