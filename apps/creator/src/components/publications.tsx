'use client';
import { useEffect, useState } from 'react';
import { request, message } from '../lib/client';
import { maxAvatarBytes } from '@shortvideo/contracts';
function Background() {
  const [id, setId] = useState<string | null>(null),
    [busy, setBusy] = useState(true),
    [note, setNote] = useState('');
  useEffect(() => {
    const ac = new AbortController();
    void request<{ id: string | null }>(
      'studio/background',
      undefined,
      ac.signal,
    )
      .then((v) => setId(v.id))
      .catch((e) => {
        if (!ac.signal.aborted) setNote(message(e));
      })
      .finally(() => {
        if (!ac.signal.aborted) setBusy(false);
      });
    return () => ac.abort();
  }, []);
  async function change(file?: File) {
    if (busy) return;
    if (file && file.size > maxAvatarBytes) {
      setNote('背景图最大 3 MB');
      return;
    }
    if (!file && !window.confirm('移除背景图并恢复使用作品封面？')) return;
    const form = new FormData();
    if (file) form.set('background', file);
    setBusy(true);
    setNote('');
    try {
      const data = await request<{ id: string | null }>(
        'studio/background',
        file ? form : {},
        undefined,
        { method: file ? 'POST' : 'PATCH' },
      );
      setId(data.id);
      setNote(file ? '已更新主页背景' : '已恢复作品封面');
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="publication-panel backdrop">
      <div className="backdrop-preview">
        {id ? (
          <img
            src={'/api/creator/background?id=' + encodeURIComponent(id)}
            alt="当前背景"
          />
        ) : (
          '使用作品封面'
        )}
      </div>
      <div>
        <h2>主页背景</h2>
        <p className="muted">
          建议使用 1179 × 909 图片，主体居中。支持 JPG、PNG、WebP，最大 3 MB。
        </p>
        <div className="post-actions">
          <label className="secondary studio-picker">
            {busy ? '处理中…' : id ? '更换背景' : '上传背景'}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={busy}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (file) void change(file);
              }}
            />
          </label>
          {id && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() => void change()}
            >
              恢复作品封面
            </button>
          )}
        </div>
        <p role="status">{note}</p>
      </div>
    </section>
  );
}
export function Publications() {
  return (
    <main className="content studio">
      <h1>主页与动态</h1>
      <Background />
      <PostManager />
    </main>
  );
}
import type { PublicationRow, Drama, Page } from '@shortvideo/contracts';
import { useRef } from 'react';

function PostManager() {
  const [works, setWorks] = useState<Drama[]>([]),
    [moreWorks, setMoreWorks] = useState(''),
    [rows, setRows] = useState<PublicationRow[]>([]),
    [more, setMore] = useState('');
  const [editing, edit] = useState<PublicationRow | null>(null),
    [busy, setBusy] = useState(false),
    [note, setNote] = useState('');
  const [body, setBody] = useState(''),
    [drama, setDrama] = useState(''),
    [episode, setEpisode] = useState('');
  const attempt = useRef({ payload: '', key: '' });
  async function loadWorks(cursor = '', signal?: AbortSignal) {
    const data = await request<Page<Drama>>(
      'studio/dramas' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
      undefined,
      signal,
    );
    if (signal?.aborted) return;
    const live = data.items.filter((d) => d.status === 'published');
    setWorks((old) => (cursor ? [...old, ...live] : live));
    setMoreWorks(data.nextCursor ?? '');
  }
  async function load(cursor = '', signal?: AbortSignal) {
    const data = await request<Page<PublicationRow>>(
      'studio/publications' +
        (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
      undefined,
      signal,
    );
    if (signal?.aborted) return;
    setRows((old) => (cursor ? [...old, ...data.items] : data.items));
    setMore(data.nextCursor ?? '');
  }
  useEffect(() => {
    const ac = new AbortController();
    setBusy(true);
    void Promise.all([loadWorks('', ac.signal), load('', ac.signal)])
      .catch((e) => {
        if (!ac.signal.aborted) setNote(message(e));
      })
      .finally(() => {
        if (!ac.signal.aborted) setBusy(false);
      });
    return () => ac.abort();
  }, []);
  function draft(post: PublicationRow | null) {
    edit(post);
    setDrama(post?.dramaId ?? '');
    setBody(post?.body ?? '');
    setEpisode(post?.episodeNo?.toString() ?? '');
    attempt.current = { payload: '', key: '' };
  }
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNote('');
    try {
      await work();
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    const data = {
      body: body.trim(),
      dramaId: drama,
      episodeNo: episode ? Number(episode) : null,
    };
    if (editing)
      await request(
        'studio/publications/' + editing.id,
        { ...data, revision: editing.revision },
        undefined,
        { method: 'PATCH' },
      );
    else {
      const payload = JSON.stringify(data);
      if (attempt.current.payload !== payload)
        attempt.current = { payload, key: crypto.randomUUID() };
      await request('studio/publications', data, undefined, {
        key: attempt.current.key,
      });
    }
    draft(null);
    setNote(editing ? '动态已更新' : '动态已发布');
    await load();
  }
  return (
    <>
      <form
        id="post-editor"
        className="publication-panel"
        onSubmit={(e) => {
          e.preventDefault();
          void run(save);
        }}
      >
        <h2>{editing ? '编辑动态' : '发布动态'}</h2>
        <div className="studio-fields">
          <label className="studio-title">
            关联剧目
            <select
              required
              value={drama}
              onChange={(e) => {
                setDrama(e.target.value);
                setEpisode('');
              }}
            >
              <option value="">请选择已发布的剧目</option>
              {editing && !works.some((w) => w.id === editing.dramaId) && (
                <option value={editing.dramaId}>{editing.title}</option>
              )}
              {works.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            关联集数（可选）
            <input
              type="number"
              min={1}
              step={1}
              placeholder="留空关联整剧"
              value={episode}
              onChange={(e) => setEpisode(e.target.value)}
            />
          </label>
          <label className="studio-summary">
            动态正文
            <textarea
              required
              maxLength={1000}
              rows={4}
              placeholder="和关注你的观众聊聊这部作品…"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
        </div>
        <div className="post-actions">
          <button className="primary" disabled={busy || !body.trim() || !drama}>
            {editing ? '保存修改' : '发布动态'}
          </button>
          {editing && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => draft(null)}
            >
              取消编辑
            </button>
          )}
          {moreWorks && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void run(() => loadWorks(moreWorks))}
            >
              加载更多剧目
            </button>
          )}
          <span className="muted">{body.length} / 1000</span>
          <span role="status">{note}</span>
        </div>
      </form>
      <section className="publication-panel">
        <h2>已发布动态</h2>
        {!rows.length && !busy && (
          <p className="muted">
            这里展示你主动发布的动态。剧集更新仍会自动展示在主页。
          </p>
        )}
        {rows.map((p) => (
          <article key={p.id} className="post-row">
            <strong>
              {p.title}
              {p.episodeNo ? ' · 第 ' + p.episodeNo + ' 集' : ''}
            </strong>
            　
            <span className="muted">
              {new Date(p.createdAt).toLocaleString('zh-CN')} ·{' '}
              {p.hidden ? '已隐藏' : '已发布'}
            </span>
            <p style={{ whiteSpace: 'pre-wrap' }}>{p.body}</p>
            <div className="post-actions">
              <button
                className="secondary"
                disabled={busy || p.hidden}
                onClick={() => {
                  draft(p);
                  document.getElementById('post-editor')?.scrollIntoView();
                }}
              >
                编辑
              </button>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('删除这条动态？相关评论将不再显示。'))
                    void run(async () => {
                      await request(
                        'studio/publications/' + p.id,
                        { deleted: true, revision: p.revision },
                        undefined,
                        { method: 'PATCH' },
                      );
                      if (editing?.id === p.id) draft(null);
                      await load();
                      setNote('动态已删除');
                    });
                }}
              >
                删除
              </button>
            </div>
          </article>
        ))}
        <div className="post-actions">
          <button
            className="secondary"
            disabled={busy}
            onClick={() => void run(() => load())}
          >
            刷新列表
          </button>
          {more && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() => void run(() => load(more))}
            >
              更多动态
            </button>
          )}
        </div>
      </section>
    </>
  );
}
