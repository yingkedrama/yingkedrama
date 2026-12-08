import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  CreatedEpisode,
  CreatedEpisodeBatch,
} from '@shortvideo/contracts';
import { message, PortalError, request } from '../lib/client';
import { prepareUpload, validateUploadFile } from '../lib/studio-upload';

type Draft = { id: string; file: File; title: string };
type Upload = {
  draft: Draft;
  episode: CreatedEpisode;
  transfer: ReturnType<typeof prepareUpload>;
  submitted: boolean;
  error: string;
};

const filenameOrder = new Intl.Collator('zh-CN', { numeric: true });

export function BatchUpload({
  path,
  capacity,
  onClose,
  onRefresh,
  onError,
}: {
  path: string;
  capacity: number;
  onClose: () => void;
  onRefresh: () => void;
  onError: (failure: unknown) => string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; titles: string[] } | null>(null);
  const [files, setFiles] = useState<Draft[]>([]);
  const [uploads, setUploads] = useState<Upload[] | null>(null);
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

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => {
      operation.current?.abort();
      modal?.close();
    };
  }, []);

  function addFiles(selected: File[]) {
    if (busy || confirming || uploads || !selected.length) return;
    const accepted: Draft[] = [];
    const rejected: string[] = [];
    for (const file of selected.sort((a, b) =>
      filenameOrder.compare(a.name, b.name),
    )) {
      try {
        validateUploadFile(file, 'video');
        accepted.push({
          file,
          id: crypto.randomUUID(),
          title: (
            file.name.replace(/\.(mp4|mov)$/i, '').trim() || file.name
          ).slice(0, 150),
        });
      } catch (failure) {
        rejected.push(file.name + '：' + message(failure));
      }
    }
    const remaining = Math.max(0, capacity - files.length);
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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (operation.current) return;
    setError('');
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    try {
      let rows = uploads;
      if (!rows) {
        const titles = files.map((row) => row.title.trim());
        if (!titles.length || titles.some((title) => !title))
          throw new Error('请填写每集标题');
        if (!attempt.current && titles.length > capacity)
          throw new Error('剩余可追加集数已变化，请减少本批文件数');
        attempt.current ??= { key: crypto.randomUUID(), titles };
        const pending = attempt.current;
        let result: CreatedEpisodeBatch;
        try {
          result = await request<CreatedEpisodeBatch>(
            path + '/episodes/batch',
            { titles: pending.titles },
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
            }
          }
          throw failure;
        }
        if (result?.episodes?.length !== files.length) {
          setConfirming(true);
          throw new Error('分集创建结果不完整，请重试确认本批分集');
        }
        rows = result.episodes.map((episode, index) => {
          const draft = files[index];
          if (!draft) throw new Error('分集与文件数量不一致');
          return {
            episode,
            draft,
            transfer: prepareUpload(path, draft.file, episode.id),
            submitted: false,
            error: '',
          };
        });
        setConfirming(false);
        setUploads(rows);
      }
      for (const row of rows) {
        if (row.submitted || controller.signal.aborted) continue;
        const id = row.episode.id;
        setActive({ id, progress: 0, waiting: 0, restarting: false });
        let uploadError = '';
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
          if (
            failure instanceof PortalError &&
            ['UPLOAD_EXPIRED', 'UPLOAD_RESTART_REQUIRED'].includes(
              failure.code ?? '',
            )
          )
            transfer = prepareUpload(path, row.draft.file, id);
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
  return (
    <dialog
      ref={dialog}
      className="studio-batch"
      aria-labelledby="studio-batch-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!operation.current) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)}>
        <header>
          <h2 id="studio-batch-title">批量上传视频</h2>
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
                  MP4 / MOV · 单集最大 900 MB · 本批最多 {capacity} 集
                </span>
                <input
                  type="file"
                  multiple
                  accept=".mp4,.mov"
                  aria-label="选择多个视频原片"
                  disabled={files.length >= capacity}
                  onChange={(event) => {
                    addFiles(Array.from(event.target.files ?? []));
                    event.target.value = '';
                  }}
                />
              </label>
              {fileError && (
                <p className="notice" role="alert">
                  {fileError}
                </p>
              )}
              {files.length > 0 && (
                <>
                  <p className="muted">
                    已选 {files.length}{' '}
                    个视频。按列表逐集上传，可先修改标题或调整顺序。
                  </p>
                  <ol className="studio-batch-list">
                    {files.map((row, index) => (
                      <li key={row.id}>
                        <label>
                          <input
                            aria-label={`视频 ${index + 1} 的分集标题`}
                            value={row.title}
                            maxLength={150}
                            required
                            onChange={(event) =>
                              setFiles(
                                files.map((item) =>
                                  item.id === row.id
                                    ? { ...item, title: event.target.value }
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
                                files.filter((item) => item.id !== row.id),
                              )
                            }
                          >
                            移除
                          </button>
                        </div>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </fieldset>
          )}
        </div>
        <footer className="studio-actions">
          <button
            type="button"
            className={finished ? 'primary' : 'secondary'}
            disabled={busy}
            onClick={onClose}
          >
            {uploads ? '返回分集列表' : '关闭'}
          </button>
          {!finished && (
            <button
              className="primary"
              disabled={busy || (!uploads && !files.length)}
            >
              {busy
                ? uploads
                  ? '逐集上传中…'
                  : '正在创建…'
                : uploads
                  ? '重试失败项'
                  : confirming
                    ? '重试本批'
                    : files.length
                      ? `添加并上传 ${files.length} 集`
                      : '添加并上传'}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
