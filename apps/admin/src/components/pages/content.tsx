'use client';
import { validDramaTitle, dramaTitleHint } from '@shortvideo/contracts';
import { PortraitPicker } from '@shortvideo/cover-cropper';
import { isPortraitCover } from '@shortvideo/contracts/cover-profiles';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type {
  Session,
  Drama,
  AdminDrama,
  CastMember,
  CreatorOption,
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
  uploadFile,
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
import { can, dramaPermissions } from '../admin-app';
import { DramaAvailabilityDialog } from '../drama-availability-dialog';

export function Dashboard({ session }: { session: Session }) {
  const stats = useResource<Overview>('/overview', 15000);
  const canOpenDramas = dramaPermissions.some((permission) =>
    can(session, permission),
  );
  const recent = useResource<Page<Drama>>(
    canOpenDramas ? '/dramas?limit=4' : null,
  );
  const quick = [
    {
      url: '/dramas',
      icon: 'clapperboard',
      title: '剧集管理',
      text: '进入剧目后上传、验收和定价',
      show: canOpenDramas,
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
            {canOpenDramas && <Link href="/dramas">剧集管理</Link>}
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
              url: '/uploads/',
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
      {canOpenDramas && (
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
      )}
    </>
  );
}
export function Dramas({ session }: { session: Session }) {
  const router = useRouter();
  const [availability, setAvailability] = useState<Drama | null>(null);
  const [message, setMessage] = useState('');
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
        subtitle="选择一部剧目，完成资料、原片上传、定价和验收发布。"
      >
        {can(session, 'media:upload') && (
          <Link href="/uploads/" className="button secondary">
            处理队列
          </Link>
        )}
        {can(session, 'content:publish') && (
          <Link href="/review" className="button secondary">
            验收队列
          </Link>
        )}
        {can(session, 'commerce:write') && (
          <Link href="/commerce-products" className="button secondary">
            商品总览
          </Link>
        )}
        {can(session, 'content:write') && (
          <Button icon="plus" onClick={() => setCreating(true)}>
            新建剧目
          </Button>
        )}
      </PageHeader>
      {message && <Notice>{message}</Notice>}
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
                      <div className="actions">
                        <Link href={'/dramas/' + d.id}>打开剧目</Link>
                        {can(session, 'content:publish') &&
                          d.status === 'published' && (
                            <Button
                              variant="danger"
                              disabled={Boolean(list.error)}
                              onClick={() => {
                                setMessage('');
                                setAvailability(d);
                              }}
                            >
                              下架
                            </Button>
                          )}
                      </div>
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
      {availability && (
        <DramaAvailabilityDialog
          drama={availability}
          onClose={() => setAvailability(null)}
          onConflict={list.reload}
          onSaved={(text) => {
            setAvailability(null);
            setMessage(text);
            setCursor('');
            list.reload();
          }}
        />
      )}
      {creating && can(session, 'content:write') && (
        <DramaForm
          canUploadCover={can(session, 'asset:write')}
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            setCreating(false);
            router.push('/dramas/' + id);
          }}
        />
      )}
    </>
  );
}
export function DramaForm({
  drama,
  canUploadCover,
  onClose,
  onSaved,
}: {
  drama?: AdminDrama;
  canUploadCover: boolean;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [titleInvalid, setTitleInvalid] = useState(
    !validDramaTitle(drama?.title ?? ''),
  );
  const categories = useResource<Category[]>('/categories'),
    assets = useResource<Asset[]>('/assets');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [coverId, setCoverId] = useState(drama?.coverAssetId ?? '');
  const [cast, setCast] = useState<CastMember[]>(drama?.cast ?? []);
  const [castUploading, setCastUploading] = useState('');
  const [castError, setCastError] = useState('');
  const [cpName, setCpName] = useState(drama?.cpName ?? '');
  const [cpCover, setCpCover] = useState(drama?.cpCoverAssetId ?? '');
  const portraits = assets.data?.filter(
    (asset) => asset.status === 'ready' && isPortraitCover(asset),
  );
  const [uploadedCpCover, setUploadedCpCover] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [coverProgress, setCoverProgress] = useState<number | null>(null);
  const coverUpload = coverProgress !== null;
  const [coverError, setCoverError] = useState('');
  const cpCoverUrl =
    assets.data?.find((asset) => asset.id === cpCover)?.url ??
    (cpCover === drama?.cpCoverAssetId ? drama.cpCoverUrl : null);
  async function uploadCpCover(file: File) {
    if (busy || coverUpload) return;
    setCoverProgress(0);
    setCoverError('');
    try {
      const id = await uploadFile(file, 'image', setCoverProgress);
      setUploadedCpCover({ id, name: file.name });
      setCpCover(id);
      assets.reload();
    } catch (failure) {
      setCoverError(errorText(failure));
    } finally {
      setCoverProgress(null);
    }
  }
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const close = () => {
    if (!busy && !coverUpload && !castUploading) onClose();
  };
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
    <Modal title={drama ? '编辑剧目资料' : '创建新剧目'} onClose={close}>
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || coverUpload || castUploading) return;
          setError('');
          const name = cpName.trim();
          if (!name && uploadedCpCover?.id === cpCover) {
            setError('请填写 CP 名称后保存图片，或选择「沿用剧目封面」。');
            return;
          }
          const f = new FormData(e.currentTarget);
          if (!validDramaTitle(String(f.get('title') ?? '')))
            return setError(dramaTitleHint);
          const body = {
            title: f.get('title'),
            summary: f.get('summary'),
            categoryId: categoryId || null,
            coverAssetId: coverId || null,
            creatorUserId: creator?.id ?? null,
            cpName: name || null,
            cpCoverAssetId: name && cpCover ? cpCover : null,
            cast: cast.map(({ imageUrl: _, ...member }) => member),
            ...(drama ? { rowVersion: drama.rowVersion } : {}),
          };
          const payload = JSON.stringify(body);
          if (attempt.current?.payload !== payload)
            attempt.current = { payload, key: crypto.randomUUID() };
          setBusy(true);
          try {
            const saved = await api<{ id: string }>(
              drama ? '/dramas/' + drama.id : '/dramas',
              {
                method: drama ? 'PATCH' : 'POST',
                key: attempt.current.key,
                body,
              },
            );
            onSaved(saved.id);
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
            aria-invalid={titleInvalid}
            aria-describedby={titleInvalid ? 'drama-title-error' : undefined}
            onChange={(event) => {
              const invalid = !validDramaTitle(event.currentTarget.value);
              event.currentTarget.setCustomValidity(
                invalid ? dramaTitleHint : '',
              );
              setTitleInvalid(invalid);
            }}
            required
            maxLength={150}
            defaultValue={drama?.title}
            placeholder="给故事一个名字"
          />
          {titleInvalid && (
            <small
              id="drama-title-error"
              role="alert"
              style={{ color: '#b42349' }}
            >
              {dramaTitleHint}
            </small>
          )}
        </Field>
        <Field label="剧情简介">
          <textarea
            name="summary"
            rows={4}
            maxLength={5000}
            defaultValue={drama?.summary}
          />
        </Field>
        <fieldset
          className="form-stack cast-editor"
          disabled={busy || !!castUploading}
        >
          <legend>角色与演员</legend>
          {cast.map((member, index) => (
            <div key={member.id} className="cast-editor-row">
              <div className="cast-editor-fields">
                <Field label="演员名">
                  <input
                    required
                    maxLength={80}
                    value={member.actorName}
                    onChange={(event) =>
                      setCast(
                        cast.map((row) =>
                          row.id === member.id
                            ? { ...row, actorName: event.target.value }
                            : row,
                        ),
                      )
                    }
                  />
                </Field>
                <Field label="角色名">
                  <input
                    required
                    maxLength={80}
                    value={member.characterName}
                    onChange={(event) =>
                      setCast(
                        cast.map((row) =>
                          row.id === member.id
                            ? { ...row, characterName: event.target.value }
                            : row,
                        ),
                      )
                    }
                  />
                </Field>
              </div>
              {member.imageUrl && (
                <img
                  className="cast-preview"
                  src={member.imageUrl}
                  alt={member.characterName || '官方人设图'}
                />
              )}
              {canUploadCover && (
                <Field label="官方人设图">
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={async (event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (!file) return;
                      setCastUploading(member.id);
                      setCastError('');
                      try {
                        const assetId = await uploadFile(
                          file,
                          'image',
                          () => {},
                        );
                        const catalog = await api<Asset[]>('/assets');
                        const imageUrl =
                          catalog.find((asset) => asset.id === assetId)?.url ??
                          null;
                        setCast((rows) =>
                          rows.map((row) =>
                            row.id === member.id
                              ? { ...row, imageAssetId: assetId, imageUrl }
                              : row,
                          ),
                        );
                      } catch (failure) {
                        setCastError(errorText(failure));
                      } finally {
                        setCastUploading('');
                      }
                    }}
                  />
                </Field>
              )}
              {member.imageAssetId && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setCast(
                      cast.map((row) =>
                        row.id === member.id
                          ? { ...row, imageAssetId: null, imageUrl: null }
                          : row,
                      ),
                    )
                  }
                >
                  移除图片
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                disabled={index === 0}
                onClick={() => {
                  const rows = [...cast];
                  const previous = rows[index - 1];
                  if (previous) {
                    rows[index - 1] = member;
                    rows[index] = previous;
                    setCast(rows);
                  }
                }}
              >
                上移
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() =>
                  setCast(cast.filter((row) => row.id !== member.id))
                }
              >
                移除角色
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            disabled={cast.length >= 30}
            onClick={() =>
              setCast([
                ...cast,
                {
                  id: crypto.randomUUID(),
                  actorName: '',
                  characterName: '',
                  imageAssetId: null,
                  imageUrl: null,
                },
              ])
            }
          >
            添加角色
          </Button>
          {castUploading && <p role="status">正在上传官方人设图…</p>}
          {castError && <Notice error>{castError}</Notice>}
        </fieldset>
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
        <Field label="CP 名称" hint="每部剧配置一个条目，留空时退出 CP 榜。">
          <input
            maxLength={80}
            value={cpName}
            onChange={(event) => setCpName(event.target.value)}
          />
        </Field>
        <Field
          label="CP 榜图片"
          hint="默认沿用 3:4 榜单封面。填写 CP 名称并保存后应用。"
        >
          <select
            value={cpCover}
            onChange={(event) => setCpCover(event.target.value)}
            disabled={busy || coverUpload || !!castUploading}
          >
            <option value="">沿用剧目封面</option>
            {cpCover && !portraits?.some((asset) => asset.id === cpCover) && (
              <option value={cpCover}>
                {uploadedCpCover?.id === cpCover
                  ? uploadedCpCover.name
                  : '当前 CP 榜图片'}
              </option>
            )}
            {portraits?.map((asset) => (
              <option key={asset.id} value={asset.id}>
                {asset.name}
              </option>
            ))}
          </select>
        </Field>
        {cpCoverUrl && (
          <Cover url={cpCoverUrl} title="CP 榜图片" className="cp-cover" />
        )}
        {canUploadCover && (
          <div className="field">
            <span>上传 CP 榜图片 · 3:4</span>
            <PortraitPicker
              disabled={busy || coverUpload || !!castUploading}
              onSelect={(file) => void uploadCpCover(file)}
            />
          </div>
        )}
        {coverProgress !== null && (
          <progress
            aria-label="CP 榜图片上传进度"
            value={coverProgress}
            max={100}
          />
        )}
        <Field
          label="封面素材 · 3:4"
          hint="可选已有竖版素材。上传新图请保存剧目后，在详情的「封面裁剪与预览」中设置竖版封面和 4:3 精选图。"
        >
          <select value={coverId} onChange={(e) => setCoverId(e.target.value)}>
            <option value="">暂不选择</option>
            {coverId && !portraits?.some((asset) => asset.id === coverId) && (
              <option value={coverId}>当前封面</option>
            )}
            {portraits?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.width}×{a.height}
              </option>
            ))}
          </select>
        </Field>
        {coverError && <Notice error>{coverError}</Notice>}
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
          <Button
            type="button"
            variant="secondary"
            onClick={close}
            disabled={busy || coverUpload || !!castUploading}
          >
            取消
          </Button>
          <Button
            type="submit"
            disabled={busy || coverUpload || !!castUploading}
          >
            {busy ? '保存中…' : drama ? '保存剧目' : '创建并继续'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
