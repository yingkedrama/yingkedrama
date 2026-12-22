'use client';
import { useEffect, useState } from 'react';
import type {
  Asset,
  Banner,
  Drama,
  Page,
  Recommendation,
} from '@shortvideo/contracts';
import { isFeaturedCover } from '@shortvideo/contracts/cover-profiles';
import { api, errorText, RequestError, useResource } from '../lib/client';
import { Badge, Button, Cover, Field, Icon, Modal, Notice, State } from './ui';
import styles from './operations.module.css';

const localDate = (value: string | null) =>
  value
    ? new Date(
        new Date(value).getTime() - new Date(value).getTimezoneOffset() * 60000,
      )
        .toISOString()
        .slice(0, 16)
    : '';

// Resolve saved selections beyond the first page as well as items now offline.
export function useSavedDramas(initial: Drama[], ids: string[]) {
  const [resolved, setResolved] = useState<Drama[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const key = ids.join(',');
  useEffect(() => {
    const controller = new AbortController();
    const wanted = new Set(key.split(',').filter(Boolean));
    if (version === 0) initial.forEach((d) => wanted.delete(d.id));
    setLoading(wanted.size > 0);
    setError('');
    if (!wanted.size) return () => controller.abort();
    async function resolve() {
      try {
        let cursor: string | null = null;
        do {
          const page: Page<Drama> = await api(
            '/dramas?limit=100' + (cursor ? '&cursor=' + cursor : ''),
            { signal: controller.signal },
          );
          const matches = page.items.filter((d) => wanted.has(d.id));
          matches.forEach((d) => wanted.delete(d.id));
          if (!controller.signal.aborted)
            setResolved((old) => [
              ...old.filter((d) => !matches.some((item) => item.id === d.id)),
              ...matches,
            ]);
          cursor = page.nextCursor;
        } while (cursor && wanted.size);
      } catch (e) {
        if (!controller.signal.aborted) setError(errorText(e));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void resolve();
    return () => controller.abort();
  }, [initial, key, version]);
  return {
    items: [
      ...initial.filter((d) => !resolved.some((item) => item.id === d.id)),
      ...resolved,
    ],
    loading,
    error,
    reload: () => setVersion((v) => v + 1),
  };
}

function Search({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <div className={styles.search}>
      <Icon name="search" size={18} />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        maxLength={100}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function DramaChoices({
  selected,
  onSelect,
  publishedOnly = false,
  disabled = false,
  full = false,
}: {
  selected: string[];
  onSelect: (drama: Drama) => void;
  publishedOnly?: boolean;
  disabled?: boolean;
  full?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query.trim());
      setCursors([]);
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);
  const params = new URLSearchParams({ limit: '12', q: search });
  if (publishedOnly) params.set('status', 'published');
  const cursor = cursors.at(-1);
  if (cursor) params.set('cursor', cursor);
  const list = useResource<Page<Drama>>('/dramas?' + params);
  return (
    <div className={styles.choices}>
      <Search label="搜索剧目名称" value={query} onChange={setQuery} />
      <State
        loading={list.loading}
        error={list.error}
        retry={list.reload}
        empty={list.data?.items.length === 0}
        emptyTitle="没有找到剧目"
        emptyText={
          publishedOnly
            ? '试试其他名称，只有已发布剧目可加入推荐。'
            : '试试其他剧目名称。'
        }
      >
        <div className={styles.dramaGrid}>
          {list.data?.items.map((d) => (
            <button
              type="button"
              key={d.id}
              className={styles.dramaChoice}
              aria-pressed={selected.includes(d.id)}
              disabled={disabled || (full && !selected.includes(d.id))}
              onClick={() => onSelect(d)}
            >
              <Cover url={d.coverUrl} title={d.title} />
              <span className={styles.choiceInfo}>
                <b>{d.title}</b>
                <small>
                  {d.categoryName ?? '未分类'} · {d.episodeCount} 集
                </small>
                <Badge status={d.status} />
              </span>
              <span className={styles.selectionMark}>
                <Icon
                  name={selected.includes(d.id) ? 'check' : 'plus'}
                  size={16}
                />
              </span>
            </button>
          ))}
        </div>
      </State>
      {(cursors.length > 0 || list.data?.nextCursor) && (
        <div className={styles.pagination}>
          <Button
            type="button"
            variant="ghost"
            disabled={list.loading || cursors.length === 0}
            onClick={() => setCursors((old) => old.slice(0, -1))}
          >
            上一页
          </Button>
          <span>第 {cursors.length + 1} 页</span>
          <Button
            type="button"
            variant="ghost"
            disabled={list.loading || !list.data?.nextCursor}
            onClick={() => {
              const next = list.data?.nextCursor;
              if (next) setCursors((old) => [...old, next]);
            }}
          >
            下一页
          </Button>
        </div>
      )}
    </div>
  );
}

export function BannerForm({
  banner,
  initialTarget,
  dramas,
  onClose,
  onSaved,
}: {
  banner: Banner | null;
  initialTarget?: { id: string; title: string };
  dramas: Drama[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const assets = useResource<Asset[]>('/assets');
  const initialTargetId = banner?.targetDramaId ?? initialTarget?.id ?? '';
  const library = useSavedDramas(
    dramas,
    initialTargetId ? [initialTargetId] : [],
  );
  const [title, setTitle] = useState(
    banner?.title ?? initialTarget?.title ?? '',
  );
  const [imageId, setImageId] = useState(banner?.imageAssetId ?? '');
  const [target, setTarget] = useState<Drama | null>(null);
  const [status, setStatus] = useState(banner?.status ?? 'draft');
  const [imageSearch, setImageSearch] = useState('');
  const [choosing, setChoosing] = useState<'image' | 'drama' | null>(
    banner ? null : 'image',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const drama = target ?? library.items.find((d) => d.id === initialTargetId);
  const targetId = target?.id ?? initialTargetId;
  const image = assets.data?.find((a) => a.id === imageId);
  const imageUrl =
    image?.url ?? (imageId === banner?.imageAssetId ? banner.imageUrl : null);
  const readyAssets =
    assets.data?.filter(
      (a) =>
        a.status === 'ready' &&
        a.name
          .toLocaleLowerCase()
          .includes(imageSearch.trim().toLocaleLowerCase()),
    ) ?? [];
  const unpublished =
    status === 'enabled' && drama && drama.status !== 'published';
  const missingLandscape =
    status === 'enabled' &&
    drama &&
    !drama.featuredCoverUrl &&
    image &&
    !isFeaturedCover(image) &&
    !(
      banner?.status === 'enabled' &&
      banner.targetDramaId === targetId &&
      banner.imageAssetId === imageId
    );
  return (
    <Modal
      title={banner ? '编辑首页轮播' : '新建首页轮播'}
      onClose={onClose}
      wide
    >
      <form
        className={styles.editor}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!imageId || !targetId) {
            setError('请选择轮播图片和目标剧目');
            return;
          }
          if (unpublished) {
            setError('启用轮播前请先发布目标剧目，或将轮播保存为草稿。');
            return;
          }
          if (missingLandscape) {
            setError('请先上传剧目的精选封面，或选择 4:3 横版轮播图片。');
            return;
          }
          const fields = new FormData(e.currentTarget);
          const startsAt = String(fields.get('startsAt') ?? '');
          const endsAt = String(fields.get('endsAt') ?? '');
          if (startsAt && endsAt && endsAt <= startsAt) {
            setError('结束时间须晚于开始时间');
            return;
          }
          setBusy(true);
          setError('');
          try {
            await api('/banners' + (banner ? '/' + banner.id : ''), {
              method: banner ? 'PATCH' : 'POST',
              body: {
                title,
                imageAssetId: imageId,
                targetDramaId: targetId,
                placement: 'home',
                sortOrder: Number(fields.get('sortOrder')),
                startsAt: startsAt ? new Date(startsAt).toISOString() : null,
                endsAt: endsAt ? new Date(endsAt).toISOString() : null,
                status,
                ...(banner ? { rowVersion: banner.rowVersion } : {}),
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
        <div className={styles.bannerLayout}>
          <div className={styles.fields}>
            {error && <Notice error>{error}</Notice>}
            <Field label="轮播标题">
              <input
                name="title"
                required
                maxLength={150}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </Field>
            <section className={styles.picker} aria-label="轮播图片">
              <div className={styles.sectionHeading}>
                <h3>轮播图片</h3>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setChoosing(choosing === 'image' ? null : 'image')
                  }
                >
                  {choosing === 'image'
                    ? '收起'
                    : imageId
                      ? '更换图片'
                      : '选择图片'}
                </Button>
              </div>
              {imageId && (
                <div className={styles.chosen + ' ' + styles.chosenBanner}>
                  <Cover url={imageUrl} title={image?.name ?? '当前轮播图片'} />
                  <div>
                    <b>{image?.name ?? '当前轮播图片'}</b>
                    <small>
                      {image
                        ? `${image.width} × ${image.height}`
                        : '已保存的备用图片'}
                    </small>
                  </div>
                  <Icon name="check" size={18} />
                </div>
              )}
              {choosing === 'image' && (
                <div className={styles.choices}>
                  <Search
                    label="搜索图片名称"
                    value={imageSearch}
                    onChange={setImageSearch}
                  />
                  <State
                    loading={assets.loading}
                    error={assets.error}
                    retry={assets.reload}
                    empty={!readyAssets.length}
                    emptyTitle="没有可用图片"
                    emptyText="可更换搜索词，或先到素材库上传图片。"
                  >
                    <div className={styles.assetGrid}>
                      {readyAssets.map((a) => (
                        <button
                          type="button"
                          key={a.id}
                          className={styles.assetChoice}
                          aria-pressed={imageId === a.id}
                          onClick={() => {
                            setImageId(a.id);
                            setChoosing(null);
                          }}
                        >
                          <div>
                            <Cover url={a.url} title={a.name} />
                            {imageId === a.id && (
                              <span className={styles.assetCheck}>
                                <Icon name="check" size={16} />
                              </span>
                            )}
                          </div>
                          <b title={a.name}>{a.name}</b>
                          <small>
                            {a.width} × {a.height}
                          </small>
                        </button>
                      ))}
                    </div>
                  </State>
                </div>
              )}
            </section>
            <section className={styles.picker} aria-label="目标剧目">
              <div className={styles.sectionHeading}>
                <h3>目标剧目</h3>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setChoosing(choosing === 'drama' ? null : 'drama')
                  }
                >
                  {choosing === 'drama'
                    ? '收起'
                    : targetId
                      ? '更换剧目'
                      : '选择剧目'}
                </Button>
              </div>
              {targetId && (
                <div className={styles.chosen}>
                  <Cover
                    url={drama?.coverUrl ?? null}
                    title={
                      drama?.title ??
                      banner?.dramaTitle ??
                      initialTarget?.title ??
                      ''
                    }
                  />
                  <div>
                    <b>
                      {drama?.title ??
                        banner?.dramaTitle ??
                        initialTarget?.title}
                    </b>
                    <small>
                      {drama?.categoryName ?? '轮播点击后跳转至此剧目'}
                    </small>
                  </div>
                  {drama && <Badge status={drama.status} />}
                </div>
              )}
              {choosing === 'drama' && (
                <DramaChoices
                  selected={[targetId]}
                  onSelect={(d) => {
                    setTarget(d);
                    setChoosing(null);
                  }}
                />
              )}
              {unpublished && (
                <Notice error>
                  目标剧目尚未发布，请先发布或将轮播保存为草稿。
                </Notice>
              )}
            </section>
            <div className="form-row">
              <Field label="展示顺序" hint="数值越小，展示越靠前">
                <input
                  name="sortOrder"
                  type="number"
                  min={0}
                  max={999}
                  defaultValue={banner?.sortOrder ?? 0}
                  required
                />
              </Field>
              <Field label="轮播状态">
                <select
                  name="status"
                  value={status}
                  onChange={(e) =>
                    setStatus(e.target.value as Banner['status'])
                  }
                >
                  <option value="draft">草稿</option>
                  <option value="enabled">启用</option>
                  <option value="disabled">停用</option>
                </select>
              </Field>
            </div>
            <div className="form-row">
              <Field label="开始时间（本地时间）">
                <input
                  name="startsAt"
                  type="datetime-local"
                  defaultValue={localDate(banner?.startsAt ?? null)}
                />
              </Field>
              <Field label="结束时间（本地时间）">
                <input
                  name="endsAt"
                  type="datetime-local"
                  defaultValue={localDate(banner?.endsAt ?? null)}
                />
              </Field>
            </div>
            <p className={styles.hint}>时间留空时不限制展示起止时间。</p>
          </div>
          <aside className={styles.livePreview}>
            <div className={styles.sectionHeading}>
              <h3>轮播效果</h3>
              <span>实时预览</span>
            </div>
            <div className={styles.hero}>
              <Cover
                url={drama?.featuredCoverUrl ?? imageUrl}
                title={title || '轮播预览'}
              />
              <div>
                <span>编辑精选</span>
                <h3>{title || '轮播标题'}</h3>
                <b>立即观看 →</b>
              </div>
            </div>
            <p>
              {drama?.featuredCoverUrl
                ? '当前使用目标剧目的 4:3 首页精选图。'
                : '未设置精选封面，将使用轮播图片。'}
            </p>
            <small>
              启用时优先使用剧目的精选封面；没有精选封面时，请选择 4:3
              横版轮播图片。
            </small>
          </aside>
        </div>
        <footer className={styles.footer}>
          <span>保存后按状态与排期展示</span>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </Button>
          <Button type="submit" disabled={busy || !!unpublished}>
            {busy ? '保存中…' : '保存轮播'}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

export function RecommendationForm({
  slot,
  dramas,
  onClose,
  onSaved,
}: {
  slot: Recommendation;
  dramas: Drama[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [chosen, setChosen] = useState<Drama[]>([]);
  const [ids, setIds] = useState(slot.dramaIds);
  const library = useSavedDramas(dramas, ids);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const available = [...library.items, ...chosen];
  const find = (id: string) => available.find((d) => d.id === id);
  const invalid = ids.filter((id) => {
    const d = find(id);
    return d ? d.status !== 'published' : !library.loading && !library.error;
  });
  const validIds = ids.filter((id) => !invalid.includes(id));
  const move = (index: number, offset: number) => {
    const next = [...ids];
    const id = next[index];
    if (!id || index + offset < 0 || index + offset >= next.length) return;
    next.splice(index, 1);
    next.splice(index + offset, 0, id);
    setIds(next);
    setAnnouncement(
      `《${find(id)?.title ?? '剧目'}》已移至第 ${index + offset + 1} 位`,
    );
  };
  return (
    <Modal title="编辑精选推荐" onClose={onClose} wide>
      <form
        className={styles.editor}
        onSubmit={async (e) => {
          e.preventDefault();
          if (library.loading || library.error) return;
          setBusy(true);
          setError('');
          const fields = new FormData(e.currentTarget);
          try {
            await api('/recommendations/' + slot.id, {
              method: 'PATCH',
              body: {
                title: fields.get('title'),
                enabled: fields.get('enabled') === 'on',
                dramaIds: validIds,
                rowVersion: slot.rowVersion,
              },
            });
            onSaved();
          } catch (e) {
            if (
              e instanceof RequestError &&
              e.code === 'INVALID_RECOMMENDATION'
            ) {
              library.reload();
              setError('剧目发布状态已变化，正在重新核对，请核对后再次保存。');
            } else {
              setError(errorText(e));
            }
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className={styles.recommendationHeader}>
          <Field label="推荐位名称">
            <input
              name="title"
              required
              maxLength={150}
              defaultValue={slot.title}
            />
          </Field>
          <label className="checkbox-row">
            <input
              name="enabled"
              type="checkbox"
              defaultChecked={slot.enabled}
            />
            启用推荐位
          </label>
        </div>
        {error && (
          <div className={styles.feedback}>
            <Notice error>{error}</Notice>
          </div>
        )}
        <div className={styles.recommendationLayout}>
          <section className={styles.candidates}>
            <div className={styles.sectionHeading}>
              <h3>添加剧目</h3>
              <span>仅已发布剧目</span>
            </div>
            <DramaChoices
              publishedOnly
              selected={ids}
              disabled={busy}
              full={validIds.length >= 24}
              onSelect={(d) => {
                setChosen((old) => [
                  ...old.filter((item) => item.id !== d.id),
                  d,
                ]);
                setIds((old) =>
                  old.includes(d.id)
                    ? old.filter((id) => id !== d.id)
                    : [...old, d.id],
                );
              }}
            />
          </section>
          <section className={styles.selected} aria-label="已选推荐剧目">
            <div className={styles.sectionHeading}>
              <h3>展示顺序</h3>
              <span>{validIds.length} / 24 部</span>
            </div>
            <p className={styles.hint}>
              按列表从上到下展示，点击箭头调整顺序。
            </p>
            {library.error && (
              <Notice error>
                {library.error}
                <Button type="button" variant="ghost" onClick={library.reload}>
                  重新加载
                </Button>
              </Notice>
            )}
            {invalid.length > 0 && (
              <div className={styles.invalidNotice}>
                <p>
                  {invalid.length}{' '}
                  部剧目已下架或不可用，保存时会自动移出推荐位。
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setIds(validIds)}
                >
                  立即移除
                </Button>
              </div>
            )}
            <div className={styles.selectedList}>
              {ids.map((id, index) => {
                const d = find(id),
                  unavailable = invalid.includes(id);
                return (
                  <article
                    key={id}
                    className={styles.selectedRow}
                    data-invalid={unavailable || undefined}
                  >
                    <span className={styles.order}>{index + 1}</span>
                    <Cover
                      url={d?.coverUrl ?? null}
                      title={d?.title ?? '待确认剧目'}
                    />
                    <div className={styles.selectedInfo}>
                      <b>
                        {d?.title ??
                          (library.loading
                            ? '正在读取剧目信息…'
                            : '剧目已不可用')}
                      </b>
                      {d ? (
                        <Badge status={d.status} />
                      ) : (
                        <small>
                          {library.loading
                            ? '正在核对发布状态'
                            : library.error
                              ? '加载失败，请重试'
                              : '保存时自动移除'}
                        </small>
                      )}
                    </div>
                    <div className={styles.rowActions}>
                      <Button
                        type="button"
                        variant="ghost"
                        className={styles.arrow}
                        aria-label={`上移${d?.title ?? '剧目'}`}
                        disabled={busy || index === 0}
                        onClick={() => move(index, -1)}
                      >
                        <Icon name="chevron-down" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`下移${d?.title ?? '剧目'}`}
                        disabled={busy || index === ids.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        <Icon name="chevron-down" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`移除${d?.title ?? '剧目'}`}
                        disabled={busy}
                        onClick={() =>
                          setIds((old) => old.filter((item) => item !== id))
                        }
                      >
                        <Icon name="x" />
                      </Button>
                    </div>
                  </article>
                );
              })}
              {!ids.length && (
                <div className={styles.emptySelection}>
                  <Icon name="list-video" size={32} />
                  <h3>还没有推荐剧目</h3>
                  <p>从剧目列表添加，最多可推荐 24 部。</p>
                </div>
              )}
            </div>
            <span className={styles.announcement} aria-live="polite">
              {announcement}
            </span>
          </section>
        </div>
        <footer className={styles.footer}>
          <span>
            {library.loading
              ? '正在核对已选剧目…'
              : `已选 ${validIds.length} 部可推荐剧目`}
          </span>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="submit"
            disabled={
              busy || library.loading || !!library.error || validIds.length > 24
            }
          >
            {busy ? '保存中…' : '保存推荐'}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
