'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';
import type { CreatorOption } from '@shortvideo/contracts';
import { message, request } from '../lib/client';

export function Brand() {
  return (
    <div className="brand">
      <img src="/creator-mark.png" alt="" width={48} height={48} />
      <div>
        <strong>呼拉圈</strong>
        <span>创作者平台</span>
      </div>
    </div>
  );
}

export function Login({
  onLogin,
  notice = '',
}: {
  onLogin: (creator: CreatorOption) => void;
  notice?: string;
}) {
  const [mode, setMode] = useState<'email' | 'phone'>('email');
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function sendCode() {
    setBusy(true);
    setError('');
    try {
      const result = await request<{ challengeId: string }>('challenge', {
        phone: phone.trim(),
      });
      setChallenge(result.challengeId);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (mode === 'phone' && !challenge)) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const creator =
        mode === 'email'
          ? await request<CreatorOption>('login', {
              email: form.get('email'),
              password: form.get('password'),
            })
          : await request<CreatorOption>('phone', {
              challengeId: challenge,
              code: form.get('code'),
            });
      onLogin(creator);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  function changeMode(next: 'email' | 'phone') {
    setMode(next);
    setError('');
  }

  return (
    <main className="login-layout">
      <section className="login-intro">
        <Brand />
        <div className="login-art" aria-hidden="true">
          <img src="/login-mascots.png" alt="" width={428} height={229} />
        </div>
        <div className="login-intro-copy">
          <h1>呼拉圈创作者平台</h1>
          <p>查看每部作品的净销售额、播放表现和观众增长。</p>
        </div>
      </section>
      <section className="login-panel">
        <form onSubmit={signIn} className="login-form">
          <header>
            <h2>登录创作者工作台</h2>
            <p className="muted">使用已开通创作者身份的呼拉圈 App 账号登录。</p>
          </header>
          <div
            className="segmented login-modes"
            role="group"
            aria-label="登录方式"
          >
            <button
              type="button"
              aria-pressed={mode === 'email'}
              disabled={busy}
              onClick={() => changeMode('email')}
            >
              邮箱密码
            </button>
            <button
              type="button"
              aria-pressed={mode === 'phone'}
              disabled={busy}
              onClick={() => changeMode('phone')}
            >
              手机验证码
            </button>
          </div>
          {(error || notice) && (
            <p className="notice" role="alert">
              {error || notice}
            </p>
          )}
          {mode === 'email' ? (
            <>
              <label className="field" key="email">
                <span>邮箱</span>
                <input
                  name="email"
                  type="email"
                  autoComplete="username"
                  required
                  maxLength={254}
                  placeholder="请输入邮箱"
                />
              </label>
              <label className="field" key="password">
                <span>密码</span>
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  maxLength={128}
                  placeholder="请输入密码"
                />
              </label>
            </>
          ) : (
            <>
              <label className="field" key="phone">
                <span>手机号</span>
                <input
                  name="phone"
                  type="tel"
                  value={phone}
                  autoComplete="tel"
                  required
                  maxLength={16}
                  placeholder="+86 及手机号（不含空格）"
                  onChange={(event) => {
                    setPhone(event.target.value);
                    setChallenge('');
                  }}
                  disabled={busy}
                />
              </label>
              <div className="field">
                <label htmlFor="creator-phone-code">验证码</label>
                <div className="code-row">
                  <input
                    id="creator-phone-code"
                    name="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    placeholder="请输入 6 位验证码"
                  />
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void sendCode()}
                    disabled={busy || !/^\+[1-9]\d{7,14}$/.test(phone.trim())}
                  >
                    {challenge ? '重新发送' : '获取验证码'}
                  </button>
                </div>
              </div>
              {challenge && (
                <p className="muted" role="status">
                  验证码已发送
                </p>
              )}
            </>
          )}
          <button
            className="primary login-submit"
            type="submit"
            disabled={busy || (mode === 'phone' && !challenge)}
          >
            {busy ? '正在处理…' : '登录工作台'}
          </button>
          <div className="login-help">
            <strong>还没开通创作者身份？</strong>
            <p>
              在呼拉圈 App 的「我的 → 创作者入驻」申请开通。注册或找回密码也可在
              App 内完成。
            </p>
          </div>
        </form>
      </section>
    </main>
  );
}
