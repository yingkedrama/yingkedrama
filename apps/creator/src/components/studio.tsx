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
import { BatchUpload } from './batch-upload';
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
  const [cursors, setCursors] = useState(['']);
  const cursor = cursors.at(-1) ?? '';
  function open(dramaId: string) {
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
        dramaId={screen.dramaId}
        onExit={onExit}
        back={() => setScreen('list')}
      />
    );
  return (
    <DramaList
      key={cursor}
      cursor={cursor}
      page={cursors.length}
      turnPage={(next) =>
        setCursors((current) =>
          next ? [...current, next] : current.slice(0, -1),
        )
      }
      create={() => {
        setCursors(['']);
        setScreen('create');
      }}
      open={open}
      onExit={onExit}
    />
  );
}

function DramaList({
  cursor,
  page,
  turnPage,
  create,
  open,
  onExit,
}: {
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
                <button
                  className="secondary"
                  onClick={() => open(drama.id)}
                  aria-label={'管理剧目 ' + drama.title}
                >
                  管理剧目
                </button>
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
          dramaId={drama.id}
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

function episodeStatus(episode: StudioEpisode) {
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
  path,
  onExit,
  onUploaded,
  blocked,
  beginUpload,
  endUpload,
}: {
  episode: StudioEpisode;
  path: string;
  onExit: Exit;
  onUploaded: () => void;
  blocked: boolean;
  beginUpload: () => boolean;
  endUpload: () => void;
}) {
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState('');
  const transfer = useRef<ReturnType<typeof prepareUpload> | null>(null);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  function choose(selected?: File) {
    setFile('');
    setError('');
    setProgress(null);
    setRestarting(false);
    transfer.current = null;
    if (!selected) return;
    try {
      transfer.current = prepareUpload(path, selected, episode.id);
      setFile(selected.name);
    } catch (failure) {
      setError(message(failure));
    }
  }

  async function upload() {
    if (!transfer.current || operation.current || !beginUpload()) return;
    setError('');
    setBusy(true);
    const controller = new AbortController();
    operation.current = controller;
    try {
      await transfer.current(
        (value, retrying) => {
          setProgress(value);
          setRestarting(retrying);
        },
        controller.signal,
        setWaiting,
      );
      if (!controller.signal.aborted) {
        setFile('');
        transfer.current = null;
        onUploaded();
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(studioError(failure, onExit));
    } finally {
      operation.current = null;
      endUpload();
      if (!controller.signal.aborted) {
        setBusy(false);
        setWaiting(0);
      }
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
            disabled={busy || blocked}
            onChange={(event) => {
              choose(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
        {file && (
          <button
            className="primary"
            disabled={busy || blocked}
            onClick={() => void upload()}
          >
            {busy ? '上传中…' : error ? '重试上传' : '上传视频'}
          </button>
        )}
      </div>
      {file && <p className="muted studio-filename">{file}</p>}
      {(progress !== null || waiting > 0) && (
        <UploadProgress
          label={'第 ' + episode.episodeNo + ' 集上传'}
          value={progress ?? 0}
          waiting={waiting}
          restarting={restarting}
        />
      )}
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
  const [batchOpen, setBatchOpen] = useState(false);
  const [uploadingEpisode, setUploadingEpisode] = useState('');
  const uploadSlot = useRef('');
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
            onClick={() => {
              if (uploadSlot.current) return;
              uploadSlot.current = 'batch';
              setBatchOpen(true);
            }}
            disabled={adding || busy || !!uploadingEpisode}
          >
            批量上传
          </button>
          <button className="secondary" onClick={refresh} disabled={busy}>
            刷新进度
          </button>
        </div>
      </div>
      {batchOpen && (
        <BatchUpload
          path={path}
          detail={detail}
          onClose={() => {
            uploadSlot.current = '';
            setBatchOpen(false);
            refresh();
          }}
          onRefresh={refresh}
          onError={(failure) => studioError(failure, onExit)}
        />
      )}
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
                <h3>第 {episode.episodeNo} 集</h3>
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
              </div>
              <EpisodeUpload
                episode={episode}
                path={path}
                onExit={onExit}
                onUploaded={refresh}
                blocked={
                  batchOpen ||
                  (!!uploadingEpisode && uploadingEpisode !== episode.id)
                }
                beginUpload={() => {
                  if (uploadSlot.current) return false;
                  uploadSlot.current = episode.id;
                  setUploadingEpisode(episode.id);
                  return true;
                }}
                endUpload={() => {
                  if (uploadSlot.current !== episode.id) return;
                  uploadSlot.current = '';
                  setUploadingEpisode('');
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DramaEditor({
  dramaId,
  onExit,
  back,
}: {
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
    ({ jobStatus }) =>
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
        <button className="secondary" onClick={back}>
          返回剧目列表
        </button>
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
