'use client';
import { validDramaTitle, dramaTitleHint } from '@shortvideo/contracts';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  Category,
  CastMember,
  CreatorDramaDetail,
  Drama,
  DramaSeriesStatus,
  Page,
} from '@shortvideo/contracts';
import {
  maxDramaEpisodes,
  maxEpisodeBatch,
  maxEpisodeNo,
} from '@shortvideo/contracts';
import { message, request, previewUrl } from '../lib/client';
import {
  CoverCropper,
  CoverImage,
  PortraitPicker,
} from '@shortvideo/cover-cropper';
import { prepareUpload } from '../lib/studio-upload';
import { DramaCastEditor, castPayload } from '@shortvideo/cast-editor';
import { useUploads } from './batch-upload';
import { validateUploadFile } from '../lib/studio-upload';
import { CreatorPricingPanel } from './creator-pricing';
import { studioError, useStudioData, useRequestKey } from '../lib/studio-state';
import type { Exit } from '../lib/studio-state';

type StudioEpisode = CreatorDramaDetail['episodes'][number];

const dramaStatus: Record<Drama['status'], string> = {
  draft: '草稿',
  review: '待验收',
  published: '已发布',
  offline: '已下架',
};
const seriesStatusLabels: Record<DramaSeriesStatus, string> = {
  ongoing: '连载中',
  completed: '已完结',
};

function Cover({
  url,
  label = '剧目封面',
  recovery,
}: {
  url: string | null;
  label?: string;
  recovery?: string | undefined;
}) {
  return (
    <div className="studio-cover">
      {url ? (
        <CoverImage src={url} recovery={recovery} alt={label} />
      ) : (
        <span>暂无封面</span>
      )}
    </div>
  );
}

function Metadata({
  drama,
  categories,
}: {
  drama?: Drama;
  categories: Category[] | null;
}) {
  const [titleInvalid, setTitleInvalid] = useState(
    !validDramaTitle(drama?.title ?? ''),
  );
  const selected = drama?.categoryId;
  const [categoryId, setCategoryId] = useState(selected ?? '');
  return (
    <div className="studio-fields">
      <label className="studio-title">
        剧目名称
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
      </label>
      <label>
        题材
        <select
          name="categoryId"
          value={categoryId}
          onChange={(event) => setCategoryId(event.target.value)}
          disabled={!categories}
        >
          <option value="">未分类</option>
          {selected && !categories?.some(({ id }) => id === selected) && (
            <option value={selected}>{drama.categoryName ?? '当前题材'}</option>
          )}
          {categories?.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        连载状态
        <select
          name="seriesStatus"
          defaultValue={drama?.seriesStatus ?? 'ongoing'}
        >
          <option value="ongoing">{seriesStatusLabels.ongoing}</option>
          <option value="completed">{seriesStatusLabels.completed}</option>
        </select>
      </label>
      <label className="studio-summary">
        剧目简介
        <textarea
          name="summary"
          rows={4}
          maxLength={5000}
          defaultValue={drama?.summary}
        />
      </label>
    </div>
  );
}

function readMetadata(form: HTMLFormElement) {
  const values = new FormData(form);
  return {
    title: String(values.get('title') ?? '').trim(),
    summary: String(values.get('summary') ?? ''),
    categoryId: String(values.get('categoryId') ?? '') || null,
    seriesStatus: String(values.get('seriesStatus') ?? ''),
  };
}

function ErrorNotice({ error, retry }: { error: string; retry?: () => void }) {
  if (!error) return null;
  return (
    <div className="notice" role="alert">
      {error}
      {retry && (
        <button className="secondary" onClick={retry} type="button">
          重试
        </button>
      )}
    </div>
  );
}

export function Studio({
  onExit,
  initialDramaId,
}: {
  onExit: Exit;
  initialDramaId: string | null;
}) {
  const [screen, setScreen] = useState<'list' | 'create' | { dramaId: string }>(
    initialDramaId ? { dramaId: initialDramaId } : 'list',
  );
  const [archiveNotice, setArchiveNotice] = useState('');
  function archived(title: string) {
    setCursors(['']);
    setArchiveNotice(`《${title}》已移至回收站。如需恢复，请联系运营。`);
    setScreen('list');
  }
  const [cursors, setCursors] = useState(['']);
  const cursor = cursors.at(-1) ?? '';
  function open(dramaId: string) {
    setArchiveNotice('');
    setScreen({ dramaId });
  }
  if (screen === 'create')
    return (
      <CreateDrama onExit={onExit} back={() => setScreen('list')} open={open} />
    );
  if (typeof screen === 'object')
    return (
      <DramaEditor
        key={screen.dramaId}
        archived={archived}
        dramaId={screen.dramaId}
        onExit={onExit}
        back={() => setScreen('list')}
      />
    );
  return (
    <DramaList
      key={cursor}
      archived={archived}
      archiveNotice={archiveNotice}
      cursor={cursor}
      page={cursors.length}
      turnPage={(next) => {
        setArchiveNotice('');
        setCursors((current) =>
          next ? [...current, next] : current.slice(0, -1),
        );
      }}
      create={() => {
        setArchiveNotice('');
        setCursors(['']);
        setScreen('create');
      }}
      open={open}
      onExit={onExit}
    />
  );
}

function DeleteDraft({
  drama,
  onExit,
  archived,
  refresh,
}: {
  drama: Drama;
  onExit: Exit;
  archived: (title: string) => void;
  refresh: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = useRequestKey();
  async function remove() {
    if (busy) return;
    setBusy(true);
    setError('');
    const input = {
      rowVersion: drama.rowVersion,
      episodeCount: drama.episodeCount,
    };
    try {
      await request(
        'studio/dramas/' + drama.id + '/archive',
        input,
        undefined,
        { key: key.forInput(input) },
      );
      dialog.current?.close();
      archived(drama.title);
    } catch (failure) {
      setError(studioError(failure, onExit));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="secondary studio-delete"
        onClick={() => {
          setError('');
          dialog.current?.showModal();
        }}
      >
        删除草稿
      </button>
      <dialog
        className="draft-confirm"
        ref={dialog}
        aria-label="删除草稿"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <h2>删除草稿</h2>
        <p>
          《{drama.title}》及其 {drama.episodeCount}{' '}
          集将移至回收站，视频和资料会保留。如需恢复，请联系运营。
        </p>
        <ErrorNotice error={error} />
        <div className="studio-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              dialog.current?.close();
              if (error) refresh();
            }}
          >
            取消
          </button>
          <button
            type="button"
            className="primary studio-delete"
            disabled={busy}
            onClick={() => void remove()}
          >
            {busy ? '删除中…' : '确认删除'}
          </button>
        </div>
      </dialog>
    </>
  );
}

function DramaList({
  archived,
  archiveNotice,
  cursor,
  page,
  turnPage,
  create,
  open,
  onExit,
}: {
  archived: (title: string) => void;
  archiveNotice: string;
  cursor: string;
  page: number;
  turnPage: (cursor: string | null) => void;
  create: () => void;
  open: (id: string) => void;
  onExit: Exit;
}) {
  const { data, error, busy, refresh } = useStudioData<Page<Drama>>(
    'studio/dramas' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
    onExit,
  );
  return (
    <main className="content studio" aria-busy={busy}>
      <div className="page-heading">
        <h1>剧目管理</h1>
        <button className="primary" onClick={create}>
          新建剧目
        </button>
      </div>
      <ErrorNotice error={error} retry={refresh} />
      {busy && !data && (
        <div className="panel empty" role="status">
          正在加载剧目…
        </div>
      )}
      {archiveNotice && (
        <p className="studio-success" role="status">
          {archiveNotice}
        </p>
      )}
      {!busy && data?.items.length === 0 && (
        <section className="panel empty">
          <h2>暂无剧目</h2>
          <p className="muted">新建剧目后即可设置封面并上传分集。</p>
        </section>
      )}
      {data && data.items.length > 0 && (
        <ul className="studio-grid">
          {data.items.map((drama) => (
            <li key={drama.id} className="panel studio-card">
              <Cover
                url={drama.coverUrl}
                recovery={previewUrl(drama.id, 'poster')}
              />
              <div className="studio-card-body">
                <span className="studio-status" data-status={drama.status}>
                  {dramaStatus[drama.status]}
                </span>
                <h2>{drama.title}</h2>
                <p className="muted">
                  {drama.categoryName ?? '未分类'} ·{' '}
                  {seriesStatusLabels[drama.seriesStatus]} ·{' '}
                  {drama.episodeCount} 集
                </p>
                <div className="studio-actions">
                  <button
                    className="secondary"
                    onClick={() => open(drama.id)}
                    aria-label={'管理剧目 ' + drama.title}
                  >
                    管理剧目
                  </button>
                  {drama.status === 'draft' && (
                    <DeleteDraft
                      drama={drama}
                      archived={(title) => {
                        archived(title);
                        refresh();
                      }}
                      refresh={refresh}
                      onExit={onExit}
                    />
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {(page > 1 || data?.nextCursor) && (
        <div className="pagination">
          <button
            className="secondary"
            disabled={page === 1 || busy}
            onClick={() => turnPage(null)}
          >
            上一页
          </button>
          <span>第 {page} 页</span>
          <button
            className="secondary"
            disabled={!data?.nextCursor || busy}
            onClick={() => data?.nextCursor && turnPage(data.nextCursor)}
          >
            下一页
          </button>
        </div>
      )}
    </main>
  );
}

function CreateDrama({
  onExit,
  back,
  open,
}: {
  onExit: Exit;
  back: () => void;
  open: (id: string) => void;
}) {
  const categories = useStudioData<Category[]>('studio/categories', onExit);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keys = useRequestKey();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const input = readMetadata(event.currentTarget);
    if (!input.title) return setError('请输入剧目名称');
    if (!validDramaTitle(input.title)) return setError(dramaTitleHint);
    setBusy(true);
    try {
      const row = await request<{ id: string }>(
        'studio/dramas',
        input,
        undefined,
        { key: keys.forInput(input) },
      );
      open(row.id);
    } catch (failure) {
      setError(studioError(failure, onExit));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="content studio">
      <div className="page-heading">
        <h1>新建剧目</h1>
        <button className="secondary" disabled={busy} onClick={back}>
          返回剧目列表
        </button>
      </div>
      <ErrorNotice error={categories.error} retry={categories.refresh} />
      <form
        className="panel studio-form"
        onSubmit={(event) => void submit(event)}
      >
        <fieldset disabled={busy}>
          <Metadata categories={categories.data} />
        </fieldset>
        <ErrorNotice error={error} />
        <button className="primary" disabled={busy || !categories.data}>
          {busy ? '正在创建…' : '创建草稿'}
        </button>
      </form>
    </main>
  );
}

function useImageUpload(path: string) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const transfer = useRef<ReturnType<typeof prepareUpload> | null>(null);
  const uploaded = useRef<string | null>(null);

  useEffect(() => {
    const url = file ? URL.createObjectURL(file) : null;
    setPreview(url);
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [file]);

  function select(file?: File) {
    transfer.current = file ? prepareUpload(path, file) : null;
    setProgress(null);
    uploaded.current = null;
    setFile(file ?? null);
  }
  async function upload(signal: AbortSignal) {
    if (transfer.current && !uploaded.current)
      uploaded.current = await transfer.current(setProgress, signal);
    return uploaded.current;
  }
  return { file, preview, progress, select, upload };
}

function searchCastDramas(params: string, signal: AbortSignal) {
  return request<Page<Drama>>('studio/dramas?' + params, undefined, signal);
}

function DramaSettings({
  drama,
  path,
  onExit,
  onSaved,
}: {
  drama: CreatorDramaDetail['drama'];
  path: string;
  onExit: Exit;
  onSaved: (message: string) => void;
}) {
  const categories = useStudioData<Category[]>('studio/categories', onExit);
  const cpImage = useImageUpload(path);
  const [cast, setCast] = useState<CastMember[]>(drama.cast ?? []);
  const [castUploading, setCastUploading] = useState(false);
  const [cpName, setCpName] = useState(drama.cpName ?? '');
  const [useDramaCover, setUseDramaCover] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  function resetCpImage() {
    cpImage.select();
    setUseDramaCover(true);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || castUploading) return;
    const input = readMetadata(event.currentTarget);
    const name = cpName.trim();
    setError('');
    if (!input.title) return setError('请输入剧目名称');
    if (!validDramaTitle(input.title)) return setError(dramaTitleHint);
    if (!name && cpImage.file)
      return setError('请填写 CP 名称后保存图片，或点「沿用剧目封面」撤销选图');
    setBusy(true);
    const controller = new AbortController();
    operation.current = controller;
    try {
      const cpCoverAssetId = name
        ? ((await cpImage.upload(controller.signal)) ??
          (useDramaCover ? null : drama.cpCoverAssetId))
        : null;
      await request(
        path,
        {
          ...input,
          coverAssetId: drama.coverAssetId,
          cast: castPayload(cast),
          cpName: name || null,
          cpCoverAssetId,
          rowVersion: drama.rowVersion,
        },
        controller.signal,
        { method: 'PATCH' },
      );
      if (!controller.signal.aborted) onSaved('剧目资料已保存。');
    } catch (failure) {
      if (!controller.signal.aborted) setError(studioError(failure, onExit));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      <CoverCropper
        key={drama.rowVersion}
        title={drama.title}
        publishedCount={drama.publishedCount}
        summary={drama.summary}
        rowVersion={drama.rowVersion}
        images={{
          poster: drama.coverUrl,
          ranking: drama.rankingCoverUrl ?? null,
          featured: drama.featuredCoverUrl ?? null,
          source: drama.coverSourceUrl ? previewUrl(drama.id, 'source') : null,
        }}
        recovery={{
          poster: previewUrl(drama.id, 'poster'),
          ranking: previewUrl(drama.id, 'ranking'),
          featured: previewUrl(drama.id, 'featured'),
        }}
        upload={(file, signal, progress) =>
          prepareUpload(path, file)((value) => progress(value), signal)
        }
        save={(input, key, signal) =>
          request(path + '/covers', input, signal, { key })
        }
        onSaved={(purpose) =>
          onSaved(
            purpose === 'poster' ? '常规封面已保存。' : '精选封面已保存。',
          )
        }
      />
      <form
        className="panel studio-form"
        onSubmit={(event) => void save(event)}
      >
        <h2>剧目资料</h2>
        <ErrorNotice error={categories.error} retry={categories.refresh} />
        <fieldset disabled={busy}>
          <Metadata drama={drama} categories={categories.data} />
        </fieldset>
        <fieldset
          className="studio-metadata-editor studio-cp-editor"
          disabled={busy}
        >
          <div>
            <label>
              CP 名称
              <input
                name="cpName"
                maxLength={80}
                value={cpName}
                onChange={(event) => setCpName(event.target.value)}
              />
            </label>
            <p className="muted">
              留空会移除 CP 榜条目。默认沿用 3:4 榜单封面，也可以单独裁剪 CP
              榜图片。
            </p>
            {(cpImage.file || (!useDramaCover && drama.cpCoverAssetId)) && (
              <button
                className="secondary"
                type="button"
                onClick={resetCpImage}
              >
                沿用剧目封面
              </button>
            )}
          </div>
          <div className="studio-cover-settings">
            <strong>CP 榜图片 · 3:4</strong>
            <Cover
              url={
                cpImage.preview ??
                (useDramaCover ? null : drama.cpCoverUrl) ??
                drama.rankingCoverUrl ??
                drama.coverUrl
              }
              recovery={
                cpImage.preview
                  ? undefined
                  : previewUrl(
                      drama.id,
                      !useDramaCover && drama.cpCoverUrl
                        ? 'cp'
                        : drama.rankingCoverUrl
                          ? 'ranking'
                          : 'poster',
                    )
              }
              label="CP 榜图片"
            />
            <PortraitPicker
              disabled={busy}
              onSelect={(file) => {
                cpImage.select(file);
                setError('');
              }}
            />
            {cpImage.file && (
              <small className="muted">{cpImage.file.name}</small>
            )}
          </div>
        </fieldset>
        <DramaCastEditor
          rows={cast}
          change={setCast}
          currentDrama={drama}
          search={searchCastDramas}
          upload={(file, signal) => prepareUpload(path, file)(() => {}, signal)}
          disabled={busy}
          uploadState={setCastUploading}
        />
        {cpImage.progress !== null && (
          <UploadProgress label="CP 榜图片上传" value={cpImage.progress} />
        )}
        <ErrorNotice error={error} />
        <button
          className="primary"
          disabled={busy || castUploading || !categories.data}
        >
          {busy ? '正在保存…' : '保存剧目资料'}
        </button>
      </form>
    </>
  );
}

function localMinute(iso?: string | null) {
  if (!iso) return '';
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

function EpisodeSettings({
  episode,
  path,
  onExit,
  refresh,
}: {
  episode: StudioEpisode;
  path: string;
  onExit: Exit;
  refresh: () => void;
}) {
  const picture = useImageUpload(path);
  const [cleared, setCleared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [time, setTime] = useState(localMinute(episode.scheduledAt));
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  const preview = picture.preview ?? (cleared ? null : episode.coverUrl);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const trialSeconds = Number(
      new FormData(event.currentTarget).get('trialSeconds'),
    );
    const title = String(
      new FormData(event.currentTarget).get('title') ?? '',
    ).trim();
    if (!title) return setError('请填写分集副标题');
    if (
      time &&
      time !== localMinute(episode.scheduledAt) &&
      new Date(time).getTime() <= Date.now()
    )
      return setError('请选择未来的发布时间');
    setBusy(true);
    setError('');
    const controller = new AbortController();
    operation.current = controller;
    try {
      const coverAssetId =
        (await picture.upload(controller.signal)) ??
        (cleared ? null : (episode.coverAssetId ?? null));
      await request(
        path + '/episodes/' + episode.id,
        {
          title,
          trialSeconds,
          rowVersion: episode.rowVersion,
          coverAssetId,
          scheduledAt:
            time === localMinute(episode.scheduledAt)
              ? (episode.scheduledAt ?? null)
              : time
                ? new Date(time).toISOString()
                : null,
        },
        controller.signal,
        { method: 'PATCH' },
      );
      refresh();
    } catch (failure) {
      if (!controller.signal.aborted) setError(studioError(failure, onExit));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <details className="episode-editor">
      <summary>编辑副标题、封面与发布时间</summary>
      <form onSubmit={(event) => void save(event)}>
        <fieldset disabled={busy}>
          <label>
            分集副标题
            <input
              name="title"
              required
              maxLength={150}
              defaultValue={episode.title}
            />
          </label>
          <label>
            定时发布（本地时间）
            <input
              type="datetime-local"
              value={time}
              disabled={
                episode.status === 'published' &&
                !episode.pendingReview &&
                !episode.scheduledAt
              }
              onChange={(event) => setTime(event.currentTarget.value)}
            />
          </label>
          <p className="muted">
            {episode.status === 'published' &&
            !episode.pendingReview &&
            !episode.scheduledAt
              ? '已上线。上传新版本后可设置发布时间。'
              : '通过运营验收后按时发布。留空或已过期时，验收通过即发布。'}
          </p>
          {time && (
            <button
              type="button"
              className="secondary"
              onClick={() => setTime('')}
            >
              取消定时
            </button>
          )}
          {episode.scheduledApproved && !time && (
            <p className="muted">取消后将退回待验收队列。</p>
          )}
          <label>
            付费试看时长（秒）
            <input
              type="number"
              min="0"
              max="300"
              step="1"
              name="trialSeconds"
              required
              defaultValue={episode.trialSeconds ?? 0}
            />
          </label>
          <p className="muted">
            0 表示关闭，最多 300
            秒。付费分集上线并生成试看片后生效，需比正片至少短 1 秒。
          </p>
          <strong>单集封面</strong>
          <div className="studio-actions">
            {preview && (
              <img className="episode-thumb" src={preview} alt="单集封面预览" />
            )}
            <PortraitPicker
              disabled={busy}
              onSelect={(file) => {
                picture.select(file);
                setCleared(false);
              }}
            />
            {(picture.file || (!cleared && episode.coverAssetId)) && (
              <button
                className="secondary"
                type="button"
                onClick={() => {
                  picture.select();
                  setCleared(true);
                }}
              >
                沿用剧目封面
              </button>
            )}
          </div>
          <ErrorNotice error={error} />
          <button type="submit" className="primary">
            {busy ? '正在保存…' : '保存分集设置'}
          </button>
        </fieldset>
      </form>
    </details>
  );
}
function episodeStatus(episode: StudioEpisode) {
  if (episode.scheduledApproved) return '已验收 · 待定时发布';
  if (episode.versionStatus === 'revoked') return '已打回';
  if (
    episode.jobStatus === 'failed' ||
    episode.jobStatus === 'cancelled' ||
    episode.versionStatus === 'failed'
  )
    return '处理失败';
  if (episode.jobStatus === 'running')
    return '转码中 · ' + episode.progress + '%';
  if (episode.jobStatus === 'pending' || episode.jobStatus === 'queued')
    return '等待转码';
  if (episode.pendingReview) return '待运营验收';
  if (episode.status === 'published') return '已发布';
  return episode.status === 'offline' ? '已下架' : '待上传';
}

function UploadProgress({
  label,
  value,
  waiting = 0,
  restarting = false,
}: {
  label: string;
  value: number;
  waiting?: number;
  restarting?: boolean;
}) {
  return (
    <div className="studio-progress">
      <progress max={100} value={value} aria-label={label} />
      <span role="status">
        {waiting > 0
          ? `上传限流，约 ${waiting} 秒后继续`
          : value < 95
            ? (restarting ? '重新上传 · ' : '') + value + '%'
            : value < 100
              ? '正在核验…'
              : '上传完成'}
      </span>
    </div>
  );
}

function EpisodeUpload({
  episode,
  start,
  blocked,
}: {
  episode: StudioEpisode;
  start: (file: File) => void;
  blocked: boolean;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  function choose(selected?: File) {
    setFile(null);
    setError('');
    if (!selected) return;
    try {
      validateUploadFile(selected, 'video');
      setFile(selected);
    } catch (failure) {
      setError(message(failure));
    }
  }
  return (
    <div className="studio-episode-upload">
      <div className="studio-actions">
        <label className="secondary studio-picker">
          {file ? '更换文件' : episode.versionStatus ? '替换视频' : '选择视频'}
          <input
            type="file"
            aria-label={'选择第 ' + episode.episodeNo + ' 集视频'}
            accept=".mp4,.mov"
            disabled={blocked}
            onChange={(event) => {
              choose(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
        {file && (
          <button
            className="primary"
            disabled={blocked}
            onClick={() => {
              start(file);
              setFile(null);
            }}
          >
            上传视频
          </button>
        )}
      </div>
      {file && <p className="muted studio-filename">{file.name}</p>}
      <ErrorNotice error={error} />
    </div>
  );
}

function Episodes({
  detail,
  path,
  onExit,
  refresh,
  busy,
}: {
  detail: CreatorDramaDetail;
  path: string;
  onExit: Exit;
  refresh: () => void;
  busy: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const uploads = useUploads();
  const task = {
    path,
    detail,
    onRefresh: refresh,
    onError: (failure: unknown) => studioError(failure, onExit),
  };
  const [error, setError] = useState('');
  const lastEpisodeNo = detail.episodes.at(-1)?.episodeNo ?? 0;
  const capacity = Math.max(
    0,
    Math.min(
      maxEpisodeBatch,
      maxDramaEpisodes - detail.episodes.length,
      maxEpisodeNo - lastEpisodeNo,
    ),
  );
  const keys = useRequestKey();
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const form = event.currentTarget;
    const episodeNo = lastEpisodeNo + 1;
    const title =
      String(new FormData(form).get('title') ?? '').trim() ||
      '第 ' + episodeNo + ' 集';
    const input = { title };
    setAdding(true);
    try {
      await request(path + '/episodes', input, undefined, {
        key: keys.forInput(input),
      });
      keys.reset();
      form.reset();
      refresh();
    } catch (failure) {
      setError(studioError(failure, onExit));
    } finally {
      setAdding(false);
    }
  }
  return (
    <section className="panel studio-form" aria-busy={busy}>
      <div className="studio-section-heading">
        <div>
          <h2>分集与视频</h2>
          <p className="muted">
            支持 MP4 或 MOV，单集最大 900
            MB。原片逐集上传，转码完成后由运营验收发布。
          </p>
        </div>
        <div className="studio-actions">
          <button
            className="primary"
            onClick={() => uploads.start(task)}
            disabled={adding || busy || uploads.occupied}
          >
            批量上传
          </button>
          <button className="secondary" onClick={refresh} disabled={busy}>
            刷新进度
          </button>
        </div>
      </div>
      <form
        className="studio-episode-form"
        onSubmit={(event) => void add(event)}
      >
        <label>
          分集名称
          <input
            name="title"
            maxLength={150}
            placeholder="留空时按集号命名"
            disabled={adding || busy || !capacity}
          />
        </label>
        <button className="secondary" disabled={adding || busy || !capacity}>
          {adding ? '正在添加…' : '添加分集'}
        </button>
      </form>
      <ErrorNotice error={error} />
      {!capacity && (
        <p className="muted">
          本剧已达到可追加的分集上限，仍可上传到已有分集。
        </p>
      )}
      {detail.episodes.length === 0 ? (
        <p className="muted">可批量上传视频并自动添加分集，也可先添加单集。</p>
      ) : (
        <ul className="studio-episodes">
          {detail.episodes.map((episode) => (
            <li key={episode.id}>
              <div className="studio-episode-title">
                <div className="studio-actions">
                  {episode.coverUrl && (
                    <img
                      className="episode-thumb"
                      src={episode.coverUrl}
                      alt="单集封面"
                    />
                  )}
                  <h3>第 {episode.episodeNo} 集</h3>
                </div>
                {!!episode.trialSeconds && (
                  <p>
                    试看 {episode.trialSeconds} 秒 ·{' '}
                    {episode.accessPolicy !== 'paid' ||
                    episode.status !== 'published'
                      ? '待付费上线'
                      : episode.trialReady
                        ? '已就绪'
                        : episode.durationMs &&
                            episode.durationMs <
                              (episode.trialSeconds + 1) * 1000
                          ? '请缩短试看时长'
                          : '正在生成试看片'}
                  </p>
                )}
                {episode.scheduledAt && (
                  <p>
                    计划发布 · {new Date(episode.scheduledAt).toLocaleString()}
                  </p>
                )}
                {episode.title.replace(/\s+/g, '') !==
                  `第${episode.episodeNo}集` && (
                  <p className="muted studio-episode-name">{episode.title}</p>
                )}
                <span
                  className="studio-status"
                  data-status={
                    episodeStatus(episode) === '处理失败'
                      ? 'failed'
                      : episode.status
                  }
                >
                  {episodeStatus(episode)}
                </span>
                {episode.sourceFilename && (
                  <p className="muted studio-episode-name">
                    当前原片：{episode.sourceFilename}
                  </p>
                )}
                {episode.rejectionReason && (
                  <p className="muted studio-episode-name">
                    打回原因：{episode.rejectionReason}
                  </p>
                )}
                <EpisodeSettings
                  key={episode.rowVersion}
                  episode={episode}
                  path={path}
                  onExit={onExit}
                  refresh={refresh}
                />
              </div>
              <EpisodeUpload
                episode={episode}
                blocked={uploads.occupied || busy}
                start={(file) =>
                  uploads.start({ ...task, single: { episode, file } })
                }
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DramaEditor({
  archived,
  dramaId,
  onExit,
  back,
}: {
  archived: (title: string) => void;
  dramaId: string;
  onExit: Exit;
  back: () => void;
}) {
  const path = 'studio/dramas/' + dramaId;
  const { data, busy, error, refresh } = useStudioData<CreatorDramaDetail>(
    path,
    onExit,
  );
  const [saved, setSaved] = useState('');
  const drama = data?.drama;
  const processing = data?.episodes.some(
    ({
      jobStatus,
      scheduledApproved,
      trialSeconds,
      trialReady,
      accessPolicy,
      status,
      durationMs,
    }) =>
      scheduledApproved ||
      (!!trialSeconds &&
        !trialReady &&
        status === 'published' &&
        accessPolicy === 'paid' &&
        (!durationMs || durationMs >= (trialSeconds + 1) * 1000)) ||
      jobStatus === 'pending' ||
      jobStatus === 'queued' ||
      jobStatus === 'running',
  );
  useEffect(() => {
    if (!processing || busy || error) return;
    const timer = window.setTimeout(refresh, 12000);
    return () => window.clearTimeout(timer);
  }, [processing, busy, error, refresh]);
  return (
    <main className="content studio">
      <div className="page-heading">
        <div>
          <h1>{drama?.title ?? '剧目详情'}</h1>
          {drama && (
            <span className="studio-status" data-status={drama.status}>
              {dramaStatus[drama.status]}
            </span>
          )}
        </div>
        <div className="studio-actions">
          {drama?.status === 'draft' && (
            <DeleteDraft
              drama={drama}
              archived={archived}
              refresh={refresh}
              onExit={onExit}
            />
          )}
          <button className="secondary" onClick={back}>
            返回剧目列表
          </button>
        </div>
      </div>
      <ErrorNotice error={error} retry={refresh} />
      {busy && !data && (
        <div className="panel empty" role="status">
          正在加载剧目…
        </div>
      )}
      {saved && (
        <p className="studio-success" role="status">
          {saved}
        </p>
      )}
      {data && (
        <>
          <DramaSettings
            key={data.drama.rowVersion}
            drama={data.drama}
            path={path}
            onExit={onExit}
            onSaved={(message) => {
              setSaved(message);
              refresh();
            }}
          />
          <CreatorPricingPanel key={dramaId} path={path} onExit={onExit} />
          <Episodes
            detail={data}
            path={path}
            onExit={onExit}
            refresh={refresh}
            busy={busy}
          />
        </>
      )}
    </main>
  );
}
