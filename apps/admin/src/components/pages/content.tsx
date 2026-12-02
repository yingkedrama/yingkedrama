'use client';
import Link from 'next/link';
import { useState } from 'react';
import type {
  Session,
  Drama,
  AdminDrama,
  CreatorOption,
  Episode,
  Category,
  Asset,
  Page,
  Overview,
} from '@shortvideo/contracts';
import {
  api,
  useResource,
  errorText,
  dateText,
  duration,
} from '../../lib/client';
import {
  Badge,
  Button,
  Cover,
  Field,
  Icon,
  Modal,
  Notice,
  PageHeader,
  State,
} from '../ui';
import { can } from '../admin-app';

export function Dashboard({ session }: { session: Session }) {
  const stats = useResource<Overview>('/overview', 15000);
  const recent = useResource<Page<Drama>>(
    session.actor.permissions.some((p) =>
      [
        'content:write',
        'media:upload',
        'content:publish',
        'banner:write',
        'recommendation:write',
      ].includes(p),
    )
      ? '/dramas?limit=4'
      : null,
  );
  const quick = [
    {
      url: '/uploads',
      icon: 'cloud-upload',
      title: '上传剧集',
      text: '选择原片，匹配分集并自动处理',
      show: can(session, 'media:upload'),
    },
    {
      url: '/operations',
      icon: 'images',
      title: '配置首页轮播',
      text: '更新观众第一眼看到的故事',
      show:
        can(session, 'banner:write') || can(session, 'recommendation:write'),
    },
    {
      url: '/accounts',
      icon: 'users-round',
      title: '管理运营账号',
      text: '按工作职责分配操作权限',
      show: session.actor.role === 'system_admin',
    },
  ].filter((q) => q.show);
  return (
    <>
      <PageHeader
        title="工作台"
        subtitle="把好故事带给更多观众，从今天的待办开始。"
      >
        {can(session, 'content:write') && (
          <Link className="button primary" href="/dramas?create=1">
            <Icon name="plus" size={18} />
            新建剧目
          </Link>
        )}
      </PageHeader>
      <State loading={stats.loading} error={stats.error} retry={stats.reload}>
        {stats.data && (
          <div className="stats-grid">
            {[
              {
                label: '已发布剧目',
                value: stats.data.published,
                icon: 'clapperboard',
                note: '当前在线的精彩故事',
              },
              {
                label: '待验收分集',
                value: stats.data.review,
                icon: 'clipboard-check',
                note: '等待内容验收',
              },
              {
                label: '处理中',
                value: stats.data.processing,
                icon: 'cloud-upload',
                note: '排队与转码任务',
              },
              {
                label: '处理失败',
                value: stats.data.failed,
                icon: 'circle-alert',
                note: '需要关注与重试',
              },
            ].map((s) => (
              <div className="panel stat" key={s.label}>
                <span>
                  {s.label}
                  <Icon name={s.icon} />
                </span>
                <strong>{s.value.toLocaleString()}</strong>
                <small>{s.note}</small>
              </div>
            ))}
          </div>
        )}
      </State>
      <div className="dashboard-columns">
        <section className="panel">
          <div className="panel-heading">
            <h2>内容待办</h2>
            <Link
              href={can(session, 'content:publish') ? '/review' : '/uploads'}
            >
              查看全部
            </Link>
          </div>
          {[
            {
              title: '待验收内容',
              text: '成片处理完成后，请检查画面与声音',
              status: 'review',
              count: stats.data?.review ?? 0,
              url: '/review',
              show: can(session, 'content:publish'),
            },
            {
              title: '失败任务',
              text: '查看失败原因，修复后重新处理',
              status: 'failed',
              count: stats.data?.failed ?? 0,
              url: '/uploads',
              show: can(session, 'media:upload'),
            },
            {
              title: '草稿剧目',
              text: '完善资料、添加封面与分集',
              status: 'draft',
              count: stats.data?.drafts ?? 0,
              url: '/dramas',
              show: can(session, 'content:write'),
            },
          ]
            .filter((x) => x.show)
            .map((x) => (
              <Link href={x.url} className="todo" key={x.status}>
                <Icon
                  name={
                    x.status === 'failed' ? 'circle-alert' : 'clipboard-check'
                  }
                />
                <div>
                  <b>
                    {x.title} · {x.count}
                  </b>
                  <small>{x.text}</small>
                </div>
                <Badge status={x.status} />
                <Icon name="chevron-right" size={16} />
              </Link>
            ))}
        </section>
        <section className="panel">
          <h2>快捷操作</h2>
          {quick.map((q) => (
            <Link className="quick-action" href={q.url} key={q.url}>
              <span className="quick-icon">
                <Icon name={q.icon} />
              </span>
              <div>
                <b>{q.title}</b>
                <small>{q.text}</small>
              </div>
              <Icon name="chevron-right" size={16} />
            </Link>
          ))}
          {!quick.length && (
            <p className="muted">请从左侧导航进入你负责的工作区。</p>
          )}
        </section>
      </div>
      <section className="panel">
        <div className="panel-heading">
          <h2>最近创建</h2>
          {recent.data && <Link href="/dramas">全部剧目 →</Link>}
        </div>
        <State
          loading={recent.loading}
          error={recent.error}
          empty={recent.data?.items.length === 0}
          retry={recent.reload}
        >
          <div className="recent-grid">
            {recent.data?.items.map((d) => (
              <Link
                className="recent-drama"
                href={'/dramas/' + d.id}
                key={d.id}
              >
                <Cover url={d.coverUrl} title={d.title} />
                <div>
                  <b>{d.title}</b>
                  <p>{d.categoryName ?? '未分类'}</p>
                  <p>
                    {d.episodeCount} 集 · 已发布 {d.publishedCount} 集
                  </p>
                  <Badge status={d.status} />
                </div>
              </Link>
            ))}
          </div>
        </State>
      </section>
    </>
  );
}
export function Dramas({ session }: { session: Session }) {
  const [q, setQ] = useState(''),
    [search, setSearch] = useState(''),
    [status, setStatus] = useState(''),
    [category, setCategory] = useState(''),
    [cursor, setCursor] = useState(''),
    [creating, setCreating] = useState(
      () =>
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).has('create'),
    );
  const categories = useResource<Category[]>('/categories');
  const list = useResource<Page<Drama>>(
    '/dramas?limit=20&q=' +
      encodeURIComponent(search) +
      (status ? '&status=' + status : '') +
      (category ? '&categoryId=' + category : '') +
      (cursor ? '&cursor=' + cursor : ''),
  );
  return (
    <>
      <PageHeader
        title="剧集管理"
        subtitle="管理每一个故事，从第一集到最后一幕。"
      >
        {can(session, 'content:write') && (
          <Button icon="plus" onClick={() => setCreating(true)}>
            新建剧目
          </Button>
        )}
      </PageHeader>
      <div className="panel">
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            setCursor('');
            setSearch(q);
          }}
        >
          <div className="search-input">
            <Icon name="search" />
            <input
              aria-label="搜索剧目"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索剧名"
              maxLength={100}
            />
          </div>
          <select
            aria-label="发布状态"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setCursor('');
            }}
          >
            <option value="">全部状态</option>
            <option value="draft">草稿</option>
            <option value="review">待验收</option>
            <option value="published">已发布</option>
            <option value="offline">已下架</option>
          </select>
          <select
            aria-label="题材"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setCursor('');
            }}
          >
            <option value="">全部题材</option>
            {categories.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <Button type="submit" variant="secondary">
            搜索
          </Button>
        </form>
        <State
          loading={list.loading}
          error={list.error}
          empty={list.data?.items.length === 0}
          retry={list.reload}
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>剧目信息</th>
                  <th>题材</th>
                  <th>分集进度</th>
                  <th>状态</th>
                  <th>更新时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.data?.items.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <Link href={'/dramas/' + d.id} className="table-drama">
                        <Cover url={d.coverUrl} title={d.title} />
                        <b>{d.title}</b>
                      </Link>
                    </td>
                    <td>{d.categoryName ?? '未分类'}</td>
                    <td>
                      <span>
                        已发布 {d.publishedCount} / {d.episodeCount} 集
                      </span>
                      <progress
                        max={Math.max(d.episodeCount, 1)}
                        value={d.publishedCount}
                      />
                    </td>
                    <td>
                      <Badge status={d.status} />
                    </td>
                    <td className="muted">{dateText(d.updatedAt)}</td>
                    <td>
                      <Link href={'/dramas/' + d.id}>管理分集</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
        <div className="pagination">
          <span>每页最多 20 条</span>
          {cursor && (
            <Button variant="secondary" onClick={() => setCursor('')}>
              返回首页
            </Button>
          )}
          <Button
            variant="secondary"
            disabled={!list.data?.nextCursor}
            onClick={() => setCursor(list.data?.nextCursor ?? '')}
          >
            下一页
            <Icon name="chevron-right" size={16} />
          </Button>
        </div>
      </div>
      {creating && (
        <DramaForm
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            list.reload();
          }}
        />
      )}
    </>
  );
}
function DramaForm({
  drama,
  onClose,
  onSaved,
}: {
  drama?: AdminDrama;
  onClose: () => void;
  onSaved: () => void;
}) {
  const categories = useResource<Category[]>('/categories'),
    assets = useResource<Asset[]>('/assets');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [categoryId, setCategoryId] = useState(drama?.categoryId ?? '');
  const [creator, setCreator] = useState<CreatorOption | null>(
    drama?.creatorUserId
      ? { id: drama.creatorUserId, displayName: drama.creatorName ?? '' }
      : null,
  );
  const [creatorQuery, setCreatorQuery] = useState('');
  const [creatorSearch, setCreatorSearch] = useState('');
  const [creatorCursor, setCreatorCursor] = useState('');
  const creators = useResource<Page<CreatorOption>>(
    creatorSearch && !drama?.creatorBindingLocked
      ? '/creators?q=' +
          encodeURIComponent(creatorSearch) +
          (creatorCursor ? '&cursor=' + creatorCursor : '')
      : null,
  );
  const findCreator = () => {
    setCreatorCursor('');
    setCreatorSearch(creatorQuery.trim());
  };
  return (
    <Modal title={drama ? '编辑剧目资料' : '创建新剧目'} onClose={onClose}>
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          const f = new FormData(e.currentTarget);
          try {
            await api(drama ? '/dramas/' + drama.id : '/dramas', {
              method: drama ? 'PATCH' : 'POST',
              key: crypto.randomUUID(),
              body: {
                title: f.get('title'),
                summary: f.get('summary'),
                categoryId: f.get('categoryId') || null,
                coverAssetId: f.get('coverAssetId') || null,
                creatorUserId: creator?.id ?? null,
                ...(drama ? { rowVersion: drama.rowVersion } : {}),
              },
            });
            onSaved();
          } catch (e) {
            setError(errorText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Notice error>{error}</Notice>}
        <Field label="剧名">
          <input
            name="title"
            required
            maxLength={150}
            defaultValue={drama?.title}
            placeholder="给故事一个名字"
          />
        </Field>
        <Field label="剧情简介">
          <textarea
            name="summary"
            rows={4}
            maxLength={5000}
            defaultValue={drama?.summary}
          />
        </Field>
        <Field
          label="题材"
          hint={categories.error || '在左侧「题材管理」新增或启用题材。'}
        >
          <select
            name="categoryId"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">未分类</option>
            {drama?.categoryId &&
              !categories.data?.some((c) => c.id === drama.categoryId) && (
                <option value={drama.categoryId}>
                  {drama.categoryName ?? '当前题材'}（当前关联）
                </option>
              )}
            {categories.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="封面素材"
          hint="可先保存草稿；发布前必须选择已就绪封面。素材在素材库上传。"
        >
          <select name="coverAssetId" defaultValue={drama?.coverAssetId ?? ''}>
            <option value="">暂不选择</option>
            {assets.data
              ?.filter((a) => a.status === 'ready')
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {a.width}×{a.height}
                </option>
              ))}
          </select>
        </Field>
        <div className="form-stack">
          {drama?.creatorBindingLocked ? (
            <p className="muted">
              创作者归属已锁定 · {creator?.displayName} · {creator?.id}
            </p>
          ) : (
            <>
              <Field
                label="绑定创作者"
                hint="上传原片前必须绑定。提交原片上传申请后归属锁定。"
              >
                <input
                  placeholder="输入完整昵称或用户 ID"
                  value={creatorQuery}
                  maxLength={80}
                  onChange={(e) => setCreatorQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      findCreator();
                    }
                  }}
                />
              </Field>
              <div className="actions">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!creatorQuery.trim()}
                  onClick={findCreator}
                >
                  查找创作者
                </Button>
                {creator && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setCreator(null)}
                  >
                    清除选择
                  </Button>
                )}
              </div>
              {creator && (
                <p className="muted">
                  已选创作者 · {creator.displayName} · {creator.id}
                </p>
              )}
              {creatorSearch && (
                <State
                  loading={creators.loading}
                  error={creators.error}
                  retry={creators.reload}
                  empty={creators.data?.items.length === 0}
                  emptyTitle="未找到已开通的创作者"
                  emptyText="请核对用户 ID，或先在用户管理开通创作者身份。"
                >
                  {creators.data?.items.map((item) => (
                    <Button
                      key={item.id}
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setCreator(item);
                        setCreatorSearch('');
                      }}
                    >
                      {item.displayName} · {item.id}
                    </Button>
                  ))}
                  {creators.data?.nextCursor && (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        setCreatorCursor(creators.data?.nextCursor ?? '')
                      }
                    >
                      下一页
                    </Button>
                  )}
                </State>
              )}
            </>
          )}
        </div>
        {assets.error && <Notice error>{assets.error}</Notice>}
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? '保存中…' : '保存剧目'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
export function DramaEditor({ id, session }: { id: string; session: Session }) {
  const drama = useResource<AdminDrama>('/dramas/' + id),
    episodes = useResource<Episode[]>('/episodes?dramaId=' + id, 10000);
  const [editing, setEditing] = useState(false),
    [adding, setAdding] = useState(false),
    [offline, setOffline] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const reload = () => {
    drama.reload();
    episodes.reload();
  };
  return (
    <>
      <Link className="back-link" href="/dramas">
        ← 返回剧集管理
      </Link>
      <PageHeader
        title={drama.data?.title ?? '剧目详情'}
        subtitle="完善资料并管理每一集的内容状态。"
      >
        {can(session, 'content:write') && (
          <Button variant="secondary" onClick={() => setEditing(true)}>
            编辑资料
          </Button>
        )}
        {can(session, 'content:publish') &&
          drama.data?.status === 'published' && (
            <Button variant="danger" onClick={() => setOffline(true)}>
              下架剧目
            </Button>
          )}
      </PageHeader>
      {error && <Notice error>{error}</Notice>}
      <State loading={drama.loading} error={drama.error} retry={drama.reload}>
        {drama.data && (
          <div className="panel drama-summary">
            <Cover url={drama.data.coverUrl} title={drama.data.title} />
            <div>
              <Badge status={drama.data.status} />
              <h2>{drama.data.title}</h2>
              <p>{drama.data.summary || '尚未填写剧情简介'}</p>
              <p className="muted">
                {drama.data.creatorUserId
                  ? '创作者 · ' +
                    drama.data.creatorName +
                    ' · ' +
                    drama.data.creatorUserId
                  : '尚未绑定创作者'}
              </p>
              <small>
                {drama.data.categoryName ?? '未分类'} · 共{' '}
                {drama.data.episodeCount} 集 · 已发布{' '}
                {drama.data.publishedCount} 集
              </small>
            </div>
          </div>
        )}
      </State>
      <section className="panel">
        <div className="panel-heading">
          <h2>分集列表</h2>
          <div className="actions">
            {can(session, 'media:upload') && (
              <Link
                href={'/uploads?dramaId=' + id}
                className="button secondary"
              >
                <Icon name="cloud-upload" size={18} />
                上传原片
              </Link>
            )}
            {can(session, 'content:write') && (
              <Button icon="plus" onClick={() => setAdding(true)}>
                添加分集
              </Button>
            )}
          </div>
        </div>
        <State
          loading={episodes.loading}
          error={episodes.error}
          retry={episodes.reload}
          empty={episodes.data?.length === 0}
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>集号 / 标题</th>
                  <th>时长</th>
                  <th>内容状态</th>
                  <th>最新原片处理</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {episodes.data?.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <b>第 {e.episodeNo} 集</b>
                      <p className="muted">{e.title}</p>
                    </td>
                    <td>{duration(e.durationMs)}</td>
                    <td>
                      <Badge status={e.status} />
                    </td>
                    <td>
                      {e.versionStatus ? (
                        <Badge status={e.versionStatus} />
                      ) : (
                        <span className="muted">待上传原片</span>
                      )}
                    </td>
                    <td>
                      {e.candidateVersionId &&
                      e.versionStatus === 'ready' &&
                      can(session, 'content:publish') ? (
                        <Link href={'/review?episodeId=' + e.id}>验收内容</Link>
                      ) : can(session, 'media:upload') ? (
                        <Link href={'/uploads?dramaId=' + id}>
                          上传 / 查看处理
                        </Link>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
      </section>
      {editing && drama.data && (
        <DramaForm
          drama={drama.data}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            reload();
          }}
        />
      )}
      {adding && (
        <Modal title="添加分集" onClose={() => setAdding(false)}>
          <form
            className="form-stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError('');
              const f = new FormData(e.currentTarget);
              try {
                await api('/dramas/' + id + '/episodes', {
                  method: 'POST',
                  key: crypto.randomUUID(),
                  body: {
                    episodeNo: Number(f.get('episodeNo')),
                    title: f.get('title'),
                  },
                });
                setAdding(false);
                reload();
              } catch (e) {
                setError(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {error && <Notice error>{error}</Notice>}
            <Field label="集号">
              <input
                type="number"
                name="episodeNo"
                min={1}
                max={10000}
                defaultValue={
                  (episodes.data?.reduce(
                    (n, e) => Math.max(n, e.episodeNo),
                    0,
                  ) ?? 0) + 1
                }
                required
              />
            </Field>
            <Field label="分集标题">
              <input
                name="title"
                maxLength={150}
                required
                placeholder="例如：不期而遇"
              />
            </Field>
            <div className="modal-actions">
              <Button type="submit" disabled={busy}>
                添加分集
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {offline && drama.data && (
        <Modal title="确认下架剧目" onClose={() => setOffline(false)}>
          <div className="form-stack">
            <p>
              下架《{drama.data.title}
              》后，将立即停止新的播放授权。已经获得的播放链接最多仍可使用 5
              分钟。
            </p>
            {error && <Notice error>{error}</Notice>}
            <div className="modal-actions">
              <Button variant="secondary" onClick={() => setOffline(false)}>
                取消
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api('/dramas/' + id + '/offline', {
                      method: 'POST',
                      body: { rowVersion: drama.data?.rowVersion },
                    });
                    setOffline(false);
                    reload();
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                确认下架
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
