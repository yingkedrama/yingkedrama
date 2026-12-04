'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  Category,
  CreatorDramaDetail,
  Drama,
  Page,
} from '@shortvideo/contracts';
import { message, PortalError, request } from '../lib/client';
import { prepareUpload } from '../lib/studio-upload';

type Exit = (notice: string) => void;
type StudioEpisode = CreatorDramaDetail['episodes'][number];

function studioError(error: unknown, onExit: Exit) {
  if (
    error instanceof PortalError &&
    (error.status === 401 || error.code === 'CREATOR_REQUIRED')
  ) {
    onExit(message(error));
    return '';
  }
  return message(error);
}

function useStudioData<T>(path: string, onExit: Exit) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => {
    setBusy(true);
    setError('');
    setRevision((value) => value + 1);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void request<T>(path, undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(studioError(failure, onExit));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [path, revision, onExit]);
  return { data, error, busy, refresh };
}

function useRequestKey() {
  const pending = useRef<{ input: string; key: string } | null>(null);
  return {
    forInput(input: object) {
      const serialized = JSON.stringify(input);
      if (pending.current?.input !== serialized)
        pending.current = { input: serialized, key: crypto.randomUUID() };
      return pending.current.key;
    },
    reset() {
      pending.current = null;
    },
  };
}

const dramaStatus: Record<Drama['status'], string> = {
  draft: '草稿',
  review: '待验收',
  published: '已发布',
  offline: '已下架',
};

function Cover({ url }: { url: string | null }) {
  const [failed, setFailed] = useState('');
  return (
    <div className="studio-cover">
      {url && url !== failed ? (
        // The API signs private image URLs for a short time.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="剧目封面" onError={() => setFailed(url)} />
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
  const selected = drama?.categoryId;
  const [categoryId, setCategoryId] = useState(selected ?? '');
  return (
    <div className="studio-fields">
      <label>
        剧目名称
        <input
          name="title"
          required
          maxLength={150}
          defaultValue={drama?.title}
        />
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

export function Studio({ onExit }: { onExit: Exit }) {
  const [screen, setScreen] = useState<'list' | 'create' | { dramaId: string }>(
    'list',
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
              <Cover url={drama.coverUrl} />
              <div className="studio-card-body">
                <span className="studio-status" data-status={drama.status}>
                  {dramaStatus[drama.status]}
                </span>
                <h2>{drama.title}</h2>
                <p className="muted">
                  {drama.categoryName ?? '未分类'} · {drama.episodeCount} 集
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

function DramaSettings({
  drama,
  path,
  onExit,
  onSaved,
}: {
  drama: Drama;
  path: string;
  onExit: Exit;
  onSaved: () => void;
}) {
  const categories = useStudioData<Category[]>('studio/categories', onExit);
  const [filename, setFilename] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const transfer = useRef<ReturnType<typeof prepareUpload> | null>(null);
  const uploadedCover = useRef<string | null>(null);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  function changeCover(file?: File) {
    setError('');
    setProgress(null);
    uploadedCover.current = null;
    transfer.current = null;
    setFilename('');
    if (!file) return;
    try {
      transfer.current = prepareUpload(path, file);
      setFilename(file.name);
    } catch (failure) {
      setError(message(failure));
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = readMetadata(event.currentTarget);
    setError('');
    if (!input.title) return setError('请输入剧目名称');
    setBusy(true);
    const controller = new AbortController();
    operation.current = controller;
    try {
      if (transfer.current && !uploadedCover.current)
        uploadedCover.current = await transfer.current(
          setProgress,
          controller.signal,
        );
      await request(
        path,
        {
          ...input,
          coverAssetId: uploadedCover.current ?? drama.coverAssetId,
          rowVersion: drama.rowVersion,
        },
        controller.signal,
        { method: 'PATCH' },
      );
      if (!controller.signal.aborted) onSaved();
    } catch (failure) {
      if (!controller.signal.aborted) setError(studioError(failure, onExit));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <form className="panel studio-form" onSubmit={(event) => void save(event)}>
      <h2>剧目资料</h2>
      <ErrorNotice error={categories.error} retry={categories.refresh} />
      <fieldset disabled={busy}>
        <Metadata drama={drama} categories={categories.data} />
        <div className="studio-cover-settings">
          <Cover url={drama.coverUrl} />
          <label>
            剧目封面
            <input
              type="file"
              accept=".jpg,.jpeg,.png,.webp"
              onChange={(event) => changeCover(event.target.files?.[0])}
            />
            {filename && <span className="muted">待保存 · {filename}</span>}
          </label>
        </div>
      </fieldset>
      {progress !== null && (
        <UploadProgress label="封面上传" value={progress} />
      )}
      <ErrorNotice error={error} />
      <button className="primary" disabled={busy || !categories.data}>
        {busy ? '正在保存…' : '保存剧目资料'}
      </button>
    </form>
  );
}

function episodeStatus(episode: StudioEpisode) {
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

function UploadProgress({ label, value }: { label: string; value: number }) {
  return (
    <div className="studio-progress">
      <progress max={100} value={value} aria-label={label} />
      <span role="status">
        {value < 95 ? value + '%' : value < 100 ? '正在核验…' : '上传完成'}
      </span>
    </div>
  );
}

function EpisodeUpload({
  episode,
  path,
  onExit,
  onUploaded,
}: {
  episode: StudioEpisode;
  path: string;
  onExit: Exit;
  onUploaded: () => void;
}) {
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const transfer = useRef<ReturnType<typeof prepareUpload> | null>(null);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  function choose(selected?: File) {
    setFile('');
    setError('');
    setProgress(null);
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
    if (!transfer.current) return;
    setError('');
    setBusy(true);
    const controller = new AbortController();
    operation.current = controller;
    try {
      await transfer.current(setProgress, controller.signal);
      if (!controller.signal.aborted) {
        setFile('');
        transfer.current = null;
        onUploaded();
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(studioError(failure, onExit));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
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
            disabled={busy}
            onChange={(event) => {
              choose(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
        {file && (
          <button
            className="primary"
            disabled={busy}
            onClick={() => void upload()}
          >
            {busy ? '上传中…' : error ? '重试上传' : '上传视频'}
          </button>
        )}
      </div>
      {file && <p className="muted studio-filename">{file}</p>}
      {progress !== null && (
        <UploadProgress
          label={'第 ' + episode.episodeNo + ' 集上传'}
          value={progress}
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
  const [error, setError] = useState('');
  const keys = useRequestKey();
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const form = event.currentTarget;
    const episodeNo = (detail.episodes.at(-1)?.episodeNo ?? 0) + 1;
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
            支持 MP4 或 MOV，单集最大 2 GiB。转码完成后由运营验收发布。
          </p>
        </div>
        <button className="secondary" onClick={refresh} disabled={busy}>
          刷新进度
        </button>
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
            disabled={adding || busy}
          />
        </label>
        <button className="primary" disabled={adding || busy}>
          {adding ? '正在添加…' : '添加分集'}
        </button>
      </form>
      <ErrorNotice error={error} />
      {detail.episodes.length === 0 ? (
        <p className="muted">添加分集后即可上传原片。</p>
      ) : (
        <ul className="studio-episodes">
          {detail.episodes.map((episode) => (
            <li key={episode.id}>
              <div className="studio-episode-title">
                <span className="muted">第 {episode.episodeNo} 集</span>
                <h3>{episode.title}</h3>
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
              </div>
              <EpisodeUpload
                episode={episode}
                path={path}
                onExit={onExit}
                onUploaded={refresh}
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
  const [saved, setSaved] = useState(false);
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
          剧目资料已保存。
        </p>
      )}
      {data && (
        <>
          <DramaSettings
            key={data.drama.rowVersion}
            drama={data.drama}
            path={path}
            onExit={onExit}
            onSaved={() => {
              setSaved(true);
              refresh();
            }}
          />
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
