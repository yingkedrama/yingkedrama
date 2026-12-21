'use client';

import { useMemo, useState } from 'react';
import type { AdminUser, Page } from '@shortvideo/contracts';
import { api, dateText, errorText, useResource } from '../../lib/client';
import { Badge, Button, Field, Modal, Notice, PageHeader, State } from '../ui';

const usersPath = '/commerce/users';

export function CommerceUsers() {
  const [cursor, setCursor] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<'create' | AdminUser | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const searchBody = useMemo(
    () => (search ? { q: search, cursor: cursor || undefined } : undefined),
    [search, cursor],
  );
  const list = useResource<Page<AdminUser>>(
    search
      ? `${usersPath}/search`
      : cursor
        ? `${usersPath}?cursor=${cursor}`
        : usersPath,
    0,
    searchBody,
  );

  function searchUsers(value: string) {
    setQuery(value);
    setSearch(value);
    setCursor('');
  }

  function open(next: typeof dialog) {
    setError('');
    setMessage('');
    setDialog(next);
  }

  async function save(work: () => Promise<void>, success: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
      setDialog(null);
      setMessage(success);
      list.reload();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="用户管理"
        subtitle="禁用和注销都会撤销用户的登录会话。注销后保留财务记录。"
      >
        <Button icon="plus" disabled={busy} onClick={() => open('create')}>
          创建用户
        </Button>
      </PageHeader>
      {error && !dialog && <Notice error>{error}</Notice>}
      {message && <Notice>{message}</Notice>}
      <section className="panel">
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            searchUsers(query.trim());
            list.reload();
          }}
        >
          <div className="search-input commerce-user-search">
            <input
              aria-label="完整邮箱、昵称或用户 ID"
              placeholder="完整邮箱、昵称或用户 ID"
              value={query}
              maxLength={254}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {(query || search) && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => searchUsers('')}
            >
              清除搜索
            </Button>
          )}
          <Button type="submit" variant="secondary">
            查找用户
          </Button>
        </form>
        <State
          loading={list.loading}
          error={list.error}
          retry={list.reload}
          empty={!list.data?.items.length}
          emptyTitle={search ? '未找到匹配账号' : '还没有注册用户'}
          emptyText={
            search
              ? '请核对完整邮箱、昵称或用户 ID。'
              : '在此创建账号，或等待用户完成邮箱注册。'
          }
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>用户</th>
                  <th>邮箱</th>
                  <th>状态</th>
                  <th>创作者</th>
                  <th>注册时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.data?.items.map((user) => (
                  <tr key={user.id}>
                    <td>
                      {user.displayName}
                      <p className="muted">{user.id}</p>
                    </td>
                    <td className="commerce-user-email">
                      {user.email ?? '—'}
                      {user.email && !user.emailVerified && (
                        <p className="muted">待验证</p>
                      )}
                    </td>
                    <td>
                      <Badge
                        status={user.status}
                        label={user.status === 'closed' ? '已注销' : undefined}
                      />
                    </td>
                    <td>{user.creatorEnabled ? '已开通' : '未开通'}</td>
                    <td>{dateText(user.createdAt)}</td>
                    <td>
                      {(user.status === 'active' ||
                        (user.status === 'disabled' &&
                          user.creatorEnabled)) && (
                        <Button
                          disabled={busy}
                          variant="ghost"
                          onClick={() =>
                            save(
                              async () => {
                                await api(`${usersPath}/${user.id}/creator`, {
                                  method: 'PUT',
                                  body: { enabled: !user.creatorEnabled },
                                });
                              },
                              user.creatorEnabled
                                ? '已关闭创作者身份。'
                                : '已开通创作者身份。',
                            )
                          }
                        >
                          {user.creatorEnabled
                            ? '关闭创作者身份'
                            : '开通创作者身份'}
                        </Button>
                      )}
                      {user.status !== 'closed' && (
                        <>
                          <Button
                            disabled={busy}
                            variant="ghost"
                            onClick={() =>
                              save(
                                async () => {
                                  await api(`${usersPath}/${user.id}`, {
                                    method: 'PUT',
                                    body: {
                                      status:
                                        user.status === 'active'
                                          ? 'disabled'
                                          : 'active',
                                    },
                                  });
                                },
                                user.status === 'active'
                                  ? '已禁用用户。'
                                  : '已启用用户。',
                              )
                            }
                          >
                            {user.status === 'active' ? '禁用用户' : '启用用户'}
                          </Button>
                          <Button
                            disabled={busy}
                            variant="ghost"
                            onClick={() => open(user)}
                          >
                            注销用户
                          </Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
        <div className="pagination">
          <Button
            variant="secondary"
            disabled={!cursor}
            onClick={() => setCursor('')}
          >
            回到第一页
          </Button>
          <Button
            variant="secondary"
            disabled={!list.data?.nextCursor}
            onClick={() => setCursor(list.data?.nextCursor ?? '')}
          >
            下一页
          </Button>
        </div>
      </section>
      {dialog && (
        <Modal
          title={dialog === 'create' ? '创建用户' : '注销用户'}
          onClose={() => {
            if (!busy) open(null);
          }}
        >
          {dialog === 'create' ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                const fields = new FormData(e.currentTarget);
                void save(async () => {
                  const user = await api<{ id: string }>(usersPath, {
                    method: 'POST',
                    body: {
                      displayName: fields.get('displayName'),
                      email: fields.get('email'),
                    },
                  });
                  searchUsers(user.id);
                }, '用户已创建。请让用户从登录页的「忘记密码」入口验证邮箱并设置密码。');
              }}
            >
              {error && <Notice error>{error}</Notice>}
              <Field label="昵称">
                <input
                  name="displayName"
                  required
                  maxLength={80}
                  disabled={busy}
                />
              </Field>
              <Field
                label="邮箱"
                hint="用户通过登录页的「忘记密码」验证邮箱并设置密码。"
              >
                <input
                  name="email"
                  type="email"
                  required
                  maxLength={254}
                  disabled={busy}
                />
              </Field>
              <div className="modal-actions">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => open(null)}
                >
                  取消
                </Button>
                <Button type="submit" disabled={busy}>
                  创建用户
                </Button>
              </div>
            </form>
          ) : (
            <div className="form-stack">
              {error && <Notice error>{error}</Notice>}
              <div className="commerce-user-email">
                <strong>{dialog.displayName}</strong>
                {dialog.email && <p>{dialog.email}</p>}
                <p className="muted">{dialog.id}</p>
              </div>
              <Notice>
                注销将撤销所有登录会话，并清除邮箱、密码和个人资料。财务记录会保留。注销后无法恢复。
              </Notice>
              <div className="modal-actions">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => open(null)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  disabled={busy}
                  onClick={() =>
                    save(async () => {
                      await api(`${usersPath}/${dialog.id}/close`, {
                        method: 'POST',
                      });
                      if (search && search.toLowerCase() !== dialog.id)
                        searchUsers(dialog.id);
                    }, '用户已注销。')
                  }
                >
                  确认注销
                </Button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
