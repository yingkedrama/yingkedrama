'use client';

import { brand, brandIcon } from '../lib/brand';
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { CreatorWebProfile } from '@shortvideo/contracts';
import { message, request } from '../lib/client';

export function Brand() {
  return (
    <div className="brand">
      <img src={brandIcon} alt="" width={48} height={48} />
      <div>
        <strong>{brand.name}</strong>
        <span>创作者平台</span>
      </div>
    </div>
  );
}

export function Login({
  onLogin,
  notice = '',
}: {
  onLogin: (creator: CreatorWebProfile) => void;
  notice?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      onLogin(
        await request<CreatorWebProfile>('login', {
          email: form.get('email'),
          password: form.get('password'),
        }),
      );
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-layout">
      <section className="login-intro">
        <Brand />
        <div className="login-art" aria-hidden="true">
          <img
            src={
              brand.id === 'ouba' ? '/ouba-mascots.png' : '/login-mascots.png'
            }
            alt=""
            width={428}
            height={229}
          />
        </div>
        <div className="login-intro-copy">
          <h1>{brand.name}创作者平台</h1>
          <p>查看每部作品的净销售额、播放表现和观众增长。</p>
        </div>
      </section>
      <section className="login-panel">
        <form onSubmit={signIn} className="login-form">
          <header>
            <h2>登录创作者工作台</h2>
            <p className="muted">
              使用已开通创作者身份的{brand.name} App 账号登录。
            </p>
          </header>
          {(error || notice) && (
            <p className="notice" role="alert">
              {error || notice}
            </p>
          )}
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
          <button
            className="primary login-submit"
            type="submit"
            disabled={busy}
          >
            {busy ? '正在处理…' : '邮箱登录'}
          </button>
          <div className="login-help">
            <strong>还没开通创作者身份？</strong>
            <p>
              在{brand.name} App 的「我的 →
              创作者入驻」申请开通。注册或找回密码也可在 App 内完成。
            </p>
          </div>
        </form>
      </section>
    </main>
  );
}
