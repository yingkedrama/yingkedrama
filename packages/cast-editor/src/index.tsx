'use client';

import { useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { maxCastIntroduction, maxRelatedDramas } from '@shortvideo/contracts';
import type {
  CastInput,
  CastMember,
  Drama,
  Page,
  RelatedDrama,
} from '@shortvideo/contracts';
import './styles.css';

type Search = (params: string, signal: AbortSignal) => Promise<Page<Drama>>;
type Props = {
  rows: CastMember[];
  change: Dispatch<SetStateAction<CastMember[]>>;
  currentDrama: Pick<Drama, 'id' | 'title'> | undefined;
  disabled: boolean;
  search: Search;
  upload: ((file: File, signal: AbortSignal) => Promise<string>) | undefined;
  uploadState: (busy: boolean) => void;
};

export function castPayload(rows: CastMember[]): CastInput {
  return rows.map(
    ({ id, characterName, imageAssetId, introduction, relatedDramas }) => ({
      id,
      characterName,
      imageAssetId,
      introduction,
      relatedDramaIds: relatedDramas.map((drama) => drama.id),
    }),
  );
}

const statusLabels = {
  published: '已上架',
  draft: '草稿',
  review: '待验收',
  offline: '已下架',
} satisfies Record<Drama['status'], string>;

function DramaCover({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false);
  return url && !failed ? (
    <img
      className="cast-poster"
      alt=""
      src={url}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  ) : (
    <small className="cast-poster" aria-hidden="true">
      暂无封面
    </small>
  );
}

function DramaPicker({
  search,
  currentDrama,
  selected,
  full,
  toggle,
}: Pick<Props, 'search' | 'currentDrama'> & {
  selected: RelatedDrama[];
  full: boolean;
  toggle: (drama: RelatedDrama) => void;
}) {
  const [term, setTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('published');
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<Page<Drama> | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const cursor = cursors.at(-1);
  useEffect(() => {
    const controller = new AbortController();
    setPage(null);
    setError('');
    const timer = setTimeout(
      async () => {
        const params = new URLSearchParams({ q: term.trim() });
        if (statusFilter) params.set('status', statusFilter);
        if (cursor) params.set('cursor', cursor);
        try {
          const result = await search(params.toString(), controller.signal);
          if (!controller.signal.aborted) setPage(result);
        } catch (e) {
          if (!controller.signal.aborted)
            setError(e instanceof Error ? e.message : '加载失败');
        }
      },
      term ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term, statusFilter, cursor, search, retry]);
  const choices = page?.items.filter((item) => item.id !== currentDrama?.id);
  const matchesSelf =
    term.trim() !== '' &&
    currentDrama?.title.toLowerCase().includes(term.trim().toLowerCase());
  const next = page?.nextCursor;
  return (
    <div className="cast-picker">
      <div className="cast-filters">
        <input
          type="search"
          aria-label="搜索关联剧"
          placeholder="输入剧名搜索"
          maxLength={100}
          value={term}
          onChange={(event) => {
            setTerm(event.target.value);
            setCursors([]);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault();
          }}
        />
        <select
          aria-label="关联剧状态"
          value={statusFilter}
          onChange={(event) => {
            setStatusFilter(event.target.value);
            setCursors([]);
          }}
        >
          <option value="">全部状态</option>
          {Object.entries(statusLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {matchesSelf && <small role="status">当前剧目无法关联自身。</small>}
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            重试
          </button>
        </p>
      ) : !choices ? (
        <small role="status">正在查找剧目…</small>
      ) : !choices.length ? (
        <small role="status">
          {next
            ? '本页没有可选剧目，请查看下一页。'
            : statusFilter
              ? '没有其他符合条件的剧目，可切换至「全部状态」查看。'
              : '没有找到其他剧目。'}
        </small>
      ) : (
        <div className="cast-options">
          {choices.map(({ id, title, status, episodeCount, coverUrl }) => {
            const checked = selected.some((item) => item.id === id);
            return (
              <button
                type="button"
                key={id}
                aria-pressed={checked}
                disabled={full && !checked}
                onClick={() => toggle({ id, title })}
              >
                <DramaCover key={coverUrl} url={coverUrl} />
                <span className="cast-option-info">
                  <span>{title}</span>
                  <small>
                    {statusLabels[status]} · {episodeCount} 集
                  </small>
                </span>
                <strong>{checked ? '已选' : '选择'}</strong>
              </button>
            );
          })}
        </div>
      )}
      {(cursor || next) && (
        <div className="cast-tools">
          <button
            type="button"
            disabled={!cursor}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            上一页
          </button>
          <button
            type="button"
            disabled={!next}
            onClick={() => next && setCursors([...cursors, next])}
          >
            下一页
          </button>
        </div>
      )}
    </div>
  );
}

export function DramaCastEditor({
  rows,
  change,
  currentDrama,
  disabled,
  upload,
  uploadState,
  search,
}: Props) {
  const [picker, setPicker] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [previews] = useState(() => new Set<string>());
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      previews.forEach((url) => URL.revokeObjectURL(url));
    },
    [previews],
  );

  function patch(id: string, fields: Partial<CastMember>) {
    change((previous) =>
      previous.map((row) => (row.id === id ? { ...row, ...fields } : row)),
    );
  }
  function release(row: CastMember) {
    if (row.imageUrl && previews.delete(row.imageUrl))
      URL.revokeObjectURL(row.imageUrl);
  }
  async function chooseImage(row: CastMember, file: File) {
    if (!upload || busy) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    uploadState(true);
    setError('');
    try {
      const imageAssetId = await upload(file, controller.signal);
      if (controller.signal.aborted) return;
      release(row);
      const imageUrl = URL.createObjectURL(file);
      previews.add(imageUrl);
      patch(row.id, { imageAssetId, imageUrl });
    } catch (e) {
      setError(e instanceof Error ? e.message : '上传失败，请重试');
    } finally {
      pending.current = null;
      setBusy(false);
      uploadState(false);
    }
  }
  function move(index: number, offset: number) {
    const ordered = [...rows];
    const [item] = ordered.splice(index, 1);
    if (item) ordered.splice(index + offset, 0, item);
    change(ordered);
  }
  return (
    <fieldset className="cast-editor" disabled={disabled || busy}>
      <legend>角色资料 · {rows.length}/30</legend>
      <small>
        只需填写角色名。可补充人设图、简介和关联剧，观众只能看到已上架的剧目。
      </small>
      {rows.map((row, index) => {
        const count = row.relatedDramas.length + (row.managedCount ?? 0);
        function toggle(target: RelatedDrama) {
          const selected = row.relatedDramas.some(
            (item) => item.id === target.id,
          );
          patch(row.id, {
            relatedDramas: selected
              ? row.relatedDramas.filter((item) => item.id !== target.id)
              : [...row.relatedDramas, target],
          });
        }
        return (
          <section
            key={row.id}
            className="cast-card"
            aria-label={'角色 ' + (index + 1)}
          >
            <div className="cast-tools">
              <strong>角色 {index + 1}</strong>
              <button
                type="button"
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                上移
              </button>
              <button
                type="button"
                disabled={index === rows.length - 1}
                onClick={() => move(index, 1)}
              >
                下移
              </button>
              <button
                type="button"
                onClick={() => {
                  release(row);
                  change(rows.filter((item) => item.id !== row.id));
                }}
              >
                移除角色
              </button>
            </div>
            <div className="cast-profile">
              {row.imageUrl ? (
                <img
                  src={row.imageUrl}
                  alt={row.characterName || '官方人设图'}
                />
              ) : (
                <span className="cast-initial">
                  {Array.from(row.characterName.trim())[0] || '角'}
                </span>
              )}
              <label>
                角色名
                <input
                  required
                  pattern=".*\S.*"
                  title="请填写角色名"
                  maxLength={80}
                  value={row.characterName}
                  onChange={(event) =>
                    patch(row.id, { characterName: event.target.value })
                  }
                />
              </label>
            </div>
            {upload && (
              <label>
                官方人设图
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void chooseImage(row, file);
                  }}
                />
              </label>
            )}
            {row.imageAssetId && (
              <button
                type="button"
                onClick={() => {
                  release(row);
                  patch(row.id, { imageAssetId: null, imageUrl: null });
                }}
              >
                移除图片
              </button>
            )}
            <label>
              角色简介
              <textarea
                rows={3}
                placeholder={`介绍角色的身份、性格或故事（最多 ${maxCastIntroduction} 字）`}
                maxLength={maxCastIntroduction}
                value={row.introduction}
                onChange={(event) =>
                  patch(row.id, { introduction: event.target.value })
                }
              />
            </label>
            <div className="cast-tools">
              <strong>
                关联剧 · {count}/{maxRelatedDramas}
              </strong>
              <button
                type="button"
                aria-expanded={picker === row.id}
                onClick={() => setPicker(picker === row.id ? '' : row.id)}
              >
                {picker === row.id ? '收起' : '选择剧目'}
              </button>
            </div>
            {!!row.managedCount && (
              <small>
                另有 {row.managedCount} 部由运营管理，保存时会保留。
              </small>
            )}
            {row.relatedDramas.length > 0 && (
              <div className="cast-tools">
                {row.relatedDramas.map((item) => (
                  <button
                    type="button"
                    className="cast-chip"
                    key={item.id}
                    aria-label={'取消关联' + item.title}
                    onClick={() => toggle(item)}
                  >
                    {item.title} ×
                  </button>
                ))}
              </div>
            )}
            {picker === row.id && (
              <DramaPicker
                currentDrama={currentDrama}
                search={search}
                selected={row.relatedDramas}
                full={count >= maxRelatedDramas}
                toggle={toggle}
              />
            )}
          </section>
        );
      })}
      {busy && <p role="status">正在上传官方人设图…</p>}
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        className="cast-add"
        disabled={rows.length >= 30}
        onClick={() =>
          change([
            ...rows,
            {
              id: crypto.randomUUID(),
              characterName: '',
              introduction: '',
              imageAssetId: null,
              imageUrl: null,
              relatedDramas: [],
            },
          ])
        }
      >
        添加角色
      </button>
    </fieldset>
  );
}
