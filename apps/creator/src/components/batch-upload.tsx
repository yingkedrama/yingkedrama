import {
  createContext,
  useContext,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { FormEvent } from 'react';
import type {
  CreatorDramaDetail,
  EpisodeUploadBatch,
  EpisodeUploadEntry,
  EpisodeUploadTarget,
} from '@shortvideo/contracts';
import {
  episodeUploadEntries,
  episodeReplacementKey,
  episodeUploadFilenameHint,
  episodeUploadLabel,
  matchesEpisodeUploadBatch,
  maxEpisodeBatch,
  planEpisodeUploads,
  videoFilename,
} from '@shortvideo/contracts';
import { message, PortalError, request } from '../lib/client';
import { prepareUpload, validateUploadFile } from '../lib/studio-upload';

type Draft = { id: string; file: File; title: string };
type Upload = {
  draft: Draft;
  episode: EpisodeUploadTarget;
  transfer: ReturnType<typeof prepareUpload>;
  submitted: boolean;
  error: string;
  stale: boolean;
};

type Single = { episode: CreatorDramaDetail['episodes'][number]; file: File };
type Task = {
  path: string;
  detail: CreatorDramaDetail;
  single?: Single;
  onRefresh: () => void;
  onError: (failure: unknown) => string;
};
const UploadContext = createContext<{
  occupied: boolean;
  start: (task: Task) => void;
} | null>(null);
export function useUploads() {
  const context = useContext(UploadContext);
  if (!context) throw new Error('Missing upload provider');
  return context;
}
export function UploadProvider({ children }: { children: ReactNode }) {
  const [task, setTask] = useState<Task | null>(null);
  return (
    <UploadContext.Provider
      value={{
        occupied: !!task,
        start: (value) => setTask((current) => current ?? value),
      }}
    >
      {children}
      {task && (
        <div className="studio">
          <BatchUpload
            {...task}
            onClose={() => {
              task.onRefresh();
              setTask(null);
            }}
          />
        </div>
      )}
    </UploadContext.Provider>
  );
}
function BatchUpload({
  single,
  path,
  detail,
  onClose,
  onRefresh,
  onError,
}: {
  single?: Single;
  path: string;
  detail: CreatorDramaDetail;
  onClose: () => void;
  onRefresh: () => void;
  onError: (failure: unknown) => string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; entries: EpisodeUploadEntry[] } | null>(
    null,
  );
  const [files, setFiles] = useState<Draft[]>([]);
  const [mode, setMode] = useState<'filename' | 'order'>('filename');
  const [approved, setApproved] = useState('');
  const [minimized, minimize] = useState(!!single);
  const [uploads, setUploads] = useState<Upload[] | null>(() =>
    single
      ? [
          {
            draft: {
              id: single.episode.id,
              file: single.file,
              title: single.episode.title,
            },
            episode: single.episode,
            transfer: prepareUpload(
              path,
              single.file,
              single.episode.id,
              single.episode.rowVersion,
            ),
            submitted: false,
            error: '',
            stale: false,
          },
        ]
      : null,
  );
  const [fileError, setFileError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [active, setActive] = useState<{
    id: string;
    progress: number;
    waiting: number;
    restarting: boolean;
  } | null>(null);
  const plan = planEpisodeUploads(
    files.map(({ file }) => file.name),
    detail.drama.title,
    detail.episodes,
    mode,
  );
  const approval = episodeReplacementKey(
    plan.matches,
    files.map(({ id }) => id),
  );
  const confirmReplacement = approved === approval;
  const planBlocked = Boolean(
    plan.error ||
      plan.matches.some(({ issue }) => issue) ||
      (plan.needsConfirmation && !confirmReplacement),
  );

  useEffect(() => {
    const modal = dialog.current;
    // Defer the automatic single-file start until after React's mount cleanup.
    const start = single
      ? window.setTimeout(() => void submit(), 0)
      : undefined;
    if (!single) modal?.showModal();
    return () => {
      window.clearTimeout(start);
      operation.current?.abort();
      modal?.close();
    };
  }, []);

  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);
  function minimizeDialog() {
    dialog.current?.close();
    minimize(true);
  }
  function addFiles(selected: File[]) {
    if (busy || confirming || uploads || !selected.length) return;
    const accepted: Draft[] = [];
    const rejected: string[] = [];
    for (const file of selected) {
      try {
        validateUploadFile(file, 'video');
        accepted.push({
          file,
          id: crypto.randomUUID(),
          title: (videoFilename(file.name)?.stem || file.name).slice(0, 150),
        });
      } catch (failure) {
        rejected.push(file.name + '：' + message(failure));
      }
    }
    const remaining = maxEpisodeBatch - files.length;
    setFiles([...files, ...accepted.slice(0, remaining)]);
    setFileError(
      [
        rejected.length
          ? `已跳过 ${rejected.length} 个文件（${rejected[0]}）。`
          : '',
        accepted.length > remaining
          ? `已跳过超出本批上限的 ${accepted.length - remaining} 个文件。`
          : '',
      ]
        .filter(Boolean)
        .join(' '),
    );
  }

  function move(index: number, offset: number) {
    setFiles((rows) => {
      const next = [...rows];
      const from = next[index];
      const to = next[index + offset];
      if (from && to) {
        next[index] = to;
        next[index + offset] = from;
      }
      return next;
    });
  }

  async function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (operation.current) return;
    setError('');
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    try {
      let rows = uploads;
      if (!rows) {
        if (!attempt.current && (!files.length || planBlocked)) return;
        attempt.current ??= {
          key: crypto.randomUUID(),
          entries: episodeUploadEntries(
            plan.matches,
            files.map(({ title }) => title),
            confirmReplacement,
          ),
        };
        const pending = attempt.current;
        let result: EpisodeUploadBatch;
        try {
          result = await request<EpisodeUploadBatch>(
            path + '/episodes/batch',
            { entries: pending.entries },
            controller.signal,
            { key: pending.key },
          );
        } catch (failure) {
          if (!controller.signal.aborted) {
            // A lost response may still have committed the rows. Retry the same request.
            const uncertain =
              !(failure instanceof PortalError) || failure.status >= 500;
            if (uncertain) setConfirming(true);
            else if (failure.status !== 429 || !confirming) {
              attempt.current = null;
              setConfirming(false);
              if (failure.status === 409) onRefresh();
            }
          }
          throw failure;
        }
        if (!matchesEpisodeUploadBatch(result, pending.entries)) {
          setConfirming(true);
          throw new Error('分集创建结果不完整，请重试确认本批分集');
        }
        rows = result.episodes.map((episode, index) => {
          const draft = files[index];
          const entry = pending.entries[index];
          if (!draft || !entry) throw new Error('分集与文件数量不一致');
          return {
            episode,
            draft: { ...draft, title: entry.title },
            transfer: prepareUpload(
              path,
              draft.file,
              episode.id,
              episode.rowVersion,
            ),
            submitted: false,
            error: '',
            stale: false,
          };
        });
        setConfirming(false);
        setUploads(rows);
      }
      for (const row of rows) {
        if (row.submitted || row.stale || controller.signal.aborted) continue;
        const id = row.episode.id;
        setActive({ id, progress: 0, waiting: 0, restarting: false });
        let uploadError = '';
        let stale = false;
        let transfer = row.transfer;
        try {
          await transfer(
            (progress, restarting) =>
              setActive({ id, progress, waiting: 0, restarting }),
            controller.signal,
            (waiting) =>
              setActive((current) =>
                current?.id === id ? { ...current, waiting } : current,
              ),
          );
        } catch (failure) {
          if (controller.signal.aborted) break;
          uploadError = onError(failure);
          if (!uploadError) break;
          stale =
            failure instanceof PortalError &&
            failure.code === 'VERSION_CONFLICT';
          if (stale) uploadError = '分集已更新，请关闭窗口，刷新后重新匹配。';
          if (
            failure instanceof PortalError &&
            ['UPLOAD_EXPIRED', 'UPLOAD_RESTART_REQUIRED'].includes(
              failure.code ?? '',
            )
          )
            transfer = prepareUpload(
              path,
              row.draft.file,
              id,
              row.episode.rowVersion,
            );
        }
        setUploads(
          (current) =>
            current?.map((entry) =>
              entry.episode.id === id
                ? {
                    ...entry,
                    submitted: !uploadError,
                    error: uploadError,
                    transfer,
                    stale,
                  }
                : entry,
            ) ?? null,
        );
        setActive(null);
      }
      if (!controller.signal.aborted) onRefresh();
    } catch (failure) {
      if (!controller.signal.aborted) setError(onError(failure));
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        setActive(null);
      }
    }
  }

  const submitted = uploads?.filter((row) => row.submitted).length ?? 0;
  const finished = uploads !== null && submitted === uploads.length;
  const canRetry = uploads?.some((row) => !row.submitted && !row.stale);
  return (
    <>
      {minimized && (
        <aside className="upload-dock" aria-live="polite">
          <strong>
            {detail.drama.title} ·{' '}
            {finished ? '已提交转码' : busy ? '后台上传中' : '上传需要处理'}
          </strong>
          <span>
            {submitted} / {uploads?.length ?? files.length} 集
            {active ? ' · 当前 ' + active.progress + '%' : ''}
          </span>
          {busy && <progress max={100} value={active?.progress ?? 0} />}
          <small>
            {busy
              ? '可切换工作台页面，请勿关闭或刷新此标签页。'
              : finished
                ? '视频已进入处理队列。'
                : '打开详情查看原因或重试。'}
          </small>
          <div className="studio-actions">
            <button
              className="secondary"
              onClick={() => {
                minimize(false);
                dialog.current?.showModal();
              }}
            >
              查看上传详情
            </button>
            {finished && (
              <button className="primary" onClick={onClose}>
                完成
              </button>
            )}
          </div>
        </aside>
      )}
      <dialog
        ref={dialog}
        className="studio-batch"
        aria-labelledby="studio-batch-title"
        onCancel={(event) => {
          event.preventDefault();
          if (!operation.current) onClose();
          else minimizeDialog();
        }}
      >
        <form onSubmit={(event) => void submit(event)}>
          <header>
            <h2 id="studio-batch-title">
              {single ? '单集上传' : '批量上传视频'}
            </h2>
          </header>
          <div className="studio-batch-body">
            {error && (
              <p className="notice" role="alert">
                {error}
              </p>
            )}
            {confirming && !uploads && (
              <p role="status">
                暂时无法确认创建结果。重试会继续同一批，避免重复添加分集。
              </p>
            )}
            {uploads ? (
              <>
                <p role="status">
                  已提交转码 {submitted} / {uploads.length} 集
                </p>
                <ol className="studio-batch-list">
                  {uploads.map(
                    ({ episode, draft, submitted, error: uploadError }) => (
                      <li key={episode.id}>
                        <div>
                          <strong>
                            第 {episode.episodeNo} 集 · {draft.title}
                          </strong>
                          <small>{draft.file.name}</small>
                        </div>
                        <div>
                          {submitted ? (
                            <small>已提交转码</small>
                          ) : active?.id === episode.id ? (
                            <>
                              <progress
                                max={100}
                                value={active.progress}
                                aria-label={`第 ${episode.episodeNo} 集上传进度`}
                              />
                              <small>
                                {active.waiting
                                  ? `上传限流，约 ${active.waiting} 秒后继续`
                                  : active.progress >= 95
                                    ? '正在核验原片…'
                                    : (active.restarting
                                        ? '重新上传 · '
                                        : '上传中 · ') +
                                      active.progress +
                                      '%'}
                              </small>
                            </>
                          ) : uploadError ? (
                            <small className="studio-upload-error">
                              上传失败 · {uploadError}
                            </small>
                          ) : (
                            <small>等待上传</small>
                          )}
                        </div>
                      </li>
                    ),
                  )}
                </ol>
              </>
            ) : (
              <fieldset disabled={busy || confirming}>
                <label
                  className="studio-dropzone"
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    addFiles(Array.from(event.dataTransfer.files));
                  }}
                >
                  <strong>选择或拖入多个视频</strong>
                  <span>
                    MP4 / MOV · 单集最大 900 MB · 本批最多 {maxEpisodeBatch} 集
                  </span>
                  <input
                    type="file"
                    multiple
                    aria-label="选择多个视频原片"
                    disabled={files.length >= maxEpisodeBatch}
                    onChange={(event) => {
                      addFiles(Array.from(event.target.files ?? []));
                      event.target.value = '';
                    }}
                  />
                </label>
                <p className="muted">{episodeUploadFilenameHint}</p>
                {fileError && (
                  <p className="notice" role="alert">
                    {fileError}
                  </p>
                )}
                {files.length > 0 && (
                  <>
                    <label>
                      分集方式
                      <select
                        value={mode}
                        onChange={(event) => {
                          setMode(
                            event.target.value === 'order'
                              ? 'order'
                              : 'filename',
                          );
                          setApproved('');
                        }}
                      >
                        <option value="filename">按文件名匹配</option>
                        <option value="order">按上传顺序追加</option>
                      </select>
                    </label>
                    <p className="muted">
                      已选 {files.length}{' '}
                      个视频，将按列表逐集上传。自动匹配有冲突时，可移除文件或切换到按上传顺序追加。
                    </p>
                    {plan.error && (
                      <p className="notice" role="alert">
                        {plan.error}
                      </p>
                    )}
                    {plan.needsConfirmation && (
                      <label className="studio-batch-confirm">
                        <input
                          type="checkbox"
                          checked={confirmReplacement}
                          onChange={(event) =>
                            setApproved(event.target.checked ? approval : '')
                          }
                        />
                        确认给已有视频的分集提交新版，审核通过后替换。
                      </label>
                    )}
                    <ol className="studio-batch-list">
                      {files.map((row, index) => {
                        const match = plan.matches[index];
                        return (
                          match && (
                            <li key={row.id}>
                              <label>
                                <strong>
                                  {match.episodeNo
                                    ? `第 ${match.episodeNo} 集`
                                    : '待匹配'}
                                </strong>
                                <small
                                  className={
                                    match.issue
                                      ? 'studio-upload-error'
                                      : 'muted'
                                  }
                                >
                                  {episodeUploadLabel(match)}
                                </small>
                                <input
                                  aria-label={`视频 ${index + 1} 的分集标题`}
                                  value={match.existing?.title ?? row.title}
                                  disabled={Boolean(match.existing)}
                                  maxLength={150}
                                  required
                                  onChange={(event) =>
                                    setFiles(
                                      files.map((item) =>
                                        item.id === row.id
                                          ? {
                                              ...item,
                                              title: event.target.value,
                                            }
                                          : item,
                                      ),
                                    )
                                  }
                                />
                                <small>{row.file.name}</small>
                              </label>
                              <div className="studio-actions">
                                <button
                                  type="button"
                                  className="secondary"
                                  aria-label={`上移 ${row.file.name}`}
                                  disabled={index === 0}
                                  onClick={() => move(index, -1)}
                                >
                                  上移
                                </button>
                                <button
                                  type="button"
                                  className="secondary"
                                  aria-label={`下移 ${row.file.name}`}
                                  disabled={index === files.length - 1}
                                  onClick={() => move(index, 1)}
                                >
                                  下移
                                </button>
                                <button
                                  type="button"
                                  className="secondary"
                                  aria-label={`移除 ${row.file.name}`}
                                  onClick={() =>
                                    setFiles(
                                      files.filter(
                                        (item) => item.id !== row.id,
                                      ),
                                    )
                                  }
                                >
                                  移除
                                </button>
                              </div>
                            </li>
                          )
                        );
                      })}
                    </ol>
                  </>
                )}
              </fieldset>
            )}
          </div>
          <footer className="studio-actions">
            {busy && (
              <button
                type="button"
                className="secondary"
                onClick={minimizeDialog}
              >
                转入后台上传
              </button>
            )}
            <button
              type="button"
              className={finished ? 'primary' : 'secondary'}
              disabled={busy}
              onClick={onClose}
            >
              {uploads ? '完成并关闭' : '关闭'}
            </button>
            {!finished && (!uploads || canRetry) && (
              <button
                className="primary"
                disabled={
                  busy ||
                  (!uploads && (!files.length || (!confirming && planBlocked)))
                }
              >
                {busy
                  ? uploads
                    ? '逐集上传中…'
                    : '正在确认分集…'
                  : uploads
                    ? '重试失败项'
                    : confirming
                      ? '重试本批'
                      : files.length
                        ? `上传 ${files.length} 集`
                        : '开始上传'}
              </button>
            )}
          </footer>
        </form>
      </dialog>
    </>
  );
}
