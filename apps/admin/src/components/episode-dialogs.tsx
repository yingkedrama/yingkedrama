'use client';

import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import {
  maxDramaEpisodes,
  maxEpisodeBatch,
  maxEpisodeNo,
} from '@shortvideo/contracts';
import type {
  CreatedEpisode,
  DeletedEpisodeBatch,
  Episode,
} from '@shortvideo/contracts';
import { api, createFileUpload, errorText, RequestError } from '../lib/client';
import { UploadProgress } from './episode-media';
import { Badge, Button, Icon, Modal, Notice } from './ui';

type EpisodeDraft = { id: string; title: string; file?: File };
type FileDraft = EpisodeDraft & { file: File };
type UploadRow = {
  episode: CreatedEpisode;
  draft: FileDraft;
  upload: ReturnType<typeof createFileUpload>;
  submitted: boolean;
  error: string;
};

const byFilename = new Intl.Collator('zh-CN', { numeric: true });
const videoTypes = 'video/mp4,video/quicktime,.mp4,.mov';

function dropIndex(list: HTMLOListElement, from: number, y: number) {
  let low = 0;
  let high = list.children.length;
  // Find the first row whose midpoint follows the pointer, including gaps.
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const row = list.children[middle];
    if (!row) return from;
    const { top, height } = row.getBoundingClientRect();
    if (y < top + height / 2) high = middle;
    else low = middle + 1;
  }
  return low > from ? low - 1 : low;
}

function listHit(list: HTMLOListElement, x: number, y: number) {
  const rect = list.getBoundingClientRect();
  const modal = list.closest('dialog')?.getBoundingClientRect();
  const top = Math.max(rect.top, modal?.top ?? 0);
  const bottom = Math.min(rect.bottom, modal?.bottom ?? window.innerHeight);
  return x >= rect.left && x <= rect.right && y >= top && y <= bottom
    ? { top, bottom }
    : null;
}

function EpisodeOrderFields<T extends EpisodeDraft>({
  rows,
  numbers,
  onChange,
  removable,
}: {
  rows: T[];
  numbers?: number[];
  onChange: (rows: T[]) => void;
  removable?: boolean;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    frame: number;
  } | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number | null } | null>(
    null,
  );
  const [announcement, setAnnouncement] = useState('');

  useEffect(() => {
    return () => {
      if (dragRef.current) cancelAnimationFrame(dragRef.current.frame);
    };
  }, []);

  const labelAt = (index: number) =>
    numbers ? `第 ${numbers[index]} 集` : `顺序 ${index + 1}`;

  function move(from: number, to: number, handle: HTMLButtonElement) {
    const row = rows[from];
    if (!row || from === to || to < 0 || to >= rows.length) return;
    const next = [...rows];
    next.splice(from, 1);
    next.splice(to, 0, row);
    onChange(next);
    setAnnouncement(`${row.title}已移至${labelAt(to)}`);
    requestAnimationFrame(() => handle.focus());
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>, from: number) {
    const list = listRef.current;
    if (event.button !== 0 || dragRef.current || !list) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const pointer = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      frame: 0,
    };
    dragRef.current = pointer;
    setDrag({ from, to: from });

    let previous: number | null = from;
    function update() {
      if (!list || dragRef.current !== pointer) return;
      const { x, y } = pointer;
      const hit = listHit(list, x, y);
      if (hit) {
        const edge = Math.min(32, (hit.bottom - hit.top) / 3);
        const scroll =
          Math.max(0, y - (hit.bottom - edge)) -
          Math.max(0, hit.top + edge - y);
        list.scrollTop += scroll / 2;
      }
      const to = hit ? dropIndex(list, from, y) : null;
      if (to !== previous) {
        previous = to;
        setDrag({ from, to });
      }
      pointer.frame = requestAnimationFrame(update);
    }
    pointer.frame = requestAnimationFrame(update);
  }

  function stopDrag(pointerId: number) {
    const pointer = dragRef.current;
    if (pointer?.pointerId !== pointerId) return false;
    cancelAnimationFrame(pointer.frame);
    dragRef.current = null;
    setDrag(null);
    return true;
  }

  return (
    <>
      <ol
        ref={listRef}
        className="episode-editor-list episode-order-list"
        data-dragging={drag ? '' : undefined}
      >
        {rows.map((row, index) => {
          const label = labelAt(index);
          const dropSide =
            drag?.to === index && drag.from !== index
              ? drag.from > index
                ? 'before'
                : 'after'
              : undefined;
          return (
            <li
              key={row.id}
              className="episode-editor-row episode-order-row"
              data-grabbed={drag?.from === index ? '' : undefined}
              data-drop-side={dropSide}
            >
              <Button
                type="button"
                variant="secondary"
                className="episode-drag-handle"
                aria-label={label + '排序'}
                aria-keyshortcuts="ArrowUp ArrowDown"
                title="拖动或按上下方向键排序"
                disabled={rows.length < 2}
                onPointerDown={(event) => startDrag(event, index)}
                onPointerMove={(event) => {
                  const pointer = dragRef.current;
                  if (pointer?.pointerId !== event.pointerId) return;
                  pointer.x = event.clientX;
                  pointer.y = event.clientY;
                }}
                onPointerUp={(event) => {
                  const list = listRef.current;
                  if (
                    stopDrag(event.pointerId) &&
                    list &&
                    listHit(list, event.clientX, event.clientY)
                  )
                    move(
                      index,
                      dropIndex(list, index, event.clientY),
                      event.currentTarget,
                    );
                }}
                onLostPointerCapture={(event) => stopDrag(event.pointerId)}
                onPointerCancel={(event) => stopDrag(event.pointerId)}
                onKeyDown={(event) => {
                  const pointer = dragRef.current;
                  if (pointer) {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      stopDrag(pointer.pointerId);
                      event.currentTarget.releasePointerCapture(
                        pointer.pointerId,
                      );
                    }
                    return;
                  }
                  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
                    return;
                  event.preventDefault();
                  move(
                    index,
                    index + (event.key === 'ArrowUp' ? -1 : 1),
                    event.currentTarget,
                  );
                }}
              >
                <Icon name="grip-vertical" size={18} />
              </Button>
              <strong>{label}</strong>
              <div className="episode-editor-title">
                <input
                  aria-label={label + '标题'}
                  placeholder="分集标题"
                  value={row.title}
                  maxLength={150}
                  required
                  onChange={(event) =>
                    onChange(
                      rows.map((entry) =>
                        entry.id === row.id
                          ? { ...entry, title: event.target.value }
                          : entry,
                      ),
                    )
                  }
                />
                {row.file && <small className="muted">{row.file.name}</small>}
              </div>
              {removable && (
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={label + '移除'}
                  onClick={() =>
                    onChange(rows.filter((entry) => entry.id !== row.id))
                  }
                >
                  移除
                </Button>
              )}
            </li>
          );
        })}
      </ol>
      <span className="episode-order-announcement" role="status">
        {announcement}
      </span>
    </>
  );
}

export function AddEpisodeDialog({
  dramaId,
  episodes,
  onClose,
  onBusyChange,
  onRefresh,
  onFinish,
}: {
  dramaId: string;
  episodes: Episode[];
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
  onFinish: (text: string) => void;
}) {
  const [files, setFiles] = useState<FileDraft[]>([]);
  const [uploads, setUploads] = useState<UploadRow[] | null>(null);
  const [active, setActive] = useState<{ id: string; progress: number } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [confirmingBatch, setConfirmingBatch] = useState(false);
  const [error, setError] = useState('');
  const [fileError, setFileError] = useState('');
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const lastEpisodeNo = Math.max(0, ...episodes.map((e) => e.episodeNo));
  const capacity = Math.max(
    0,
    Math.min(
      maxEpisodeBatch,
      maxDramaEpisodes - episodes.length,
      maxEpisodeNo - lastEpisodeNo,
    ),
  );
  const submittedCount = uploads?.filter((row) => row.submitted).length ?? 0;
  const endpoint = '/dramas/' + dramaId + '/episodes/batch';
  const keyFor = (body: unknown) => {
    const payload = JSON.stringify(body);
    if (attempt.current?.payload !== payload)
      attempt.current = { payload, key: crypto.randomUUID() };
    return attempt.current.key;
  };

  function addFiles(selected: File[]) {
    if (!selected.length || busy || confirmingBatch) return;
    const accepted: FileDraft[] = [];
    const rejected: string[] = [];
    for (const file of selected.sort((a, b) =>
      byFilename.compare(a.name, b.name),
    )) {
      if (
        !/\.(mp4|mov)$/i.test(file.name) ||
        file.name.length > 200 ||
        !file.size ||
        file.size > 2_147_483_648
      ) {
        rejected.push(file.name);
        continue;
      }
      accepted.push({
        id: crypto.randomUUID(),
        title: (
          file.name.replace(/\.(mp4|mov)$/i, '').trim() || file.name
        ).slice(0, 150),
        file,
      });
    }
    const available = Math.max(0, capacity - files.length);
    setFiles([...files, ...accepted.slice(0, available)]);
    const messages = [];
    if (rejected.length)
      messages.push(
        `无法添加 ${rejected.length} 个文件（如 ${rejected[0]}）。请选择非空的 MP4 或 MOV，单个最大 2 GB，文件名最多 200 个字符。`,
      );
    if (accepted.length > available)
      messages.push(
        `本批最多可添加 ${capacity} 个文件，已跳过超出的 ${accepted.length - available} 个文件。`,
      );
    setFileError(messages.join(' '));
  }

  async function uploadRemaining(rows: UploadRow[]) {
    let failures = 0;
    for (const row of rows) {
      if (row.submitted) continue;
      const id = row.episode.id;
      setActive({ id, progress: 0 });
      let uploadError = '';
      try {
        await row.upload((progress) => setActive({ id, progress }));
      } catch (failure) {
        failures++;
        uploadError = errorText(failure);
      }
      setUploads(
        (current) =>
          current?.map((entry) =>
            entry.episode.id === id
              ? { ...entry, submitted: !uploadError, error: uploadError }
              : entry,
          ) ?? null,
      );
    }
    if (!failures) onFinish(`已添加 ${rows.length} 集，原片均已提交处理。`);
    else onRefresh();
  }

  return (
    <Modal title="添加分集" onClose={onClose} wide={Boolean(files.length)}>
      <form
        className="form-stack"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || (!uploads && !files.length)) return;
          setBusy(true);
          onBusyChange(true);
          setError('');
          try {
            if (uploads) {
              await uploadRemaining(uploads);
            } else {
              const body = { titles: files.map((row) => row.title.trim()) };
              if (body.titles.some((title) => !title))
                throw new Error('请填写每集的标题。');
              let result: { episodes: CreatedEpisode[] };
              try {
                result = await api(endpoint, {
                  method: 'POST',
                  key: keyFor(body),
                  body,
                });
              } catch (failure) {
                if (!(failure instanceof RequestError) || failure.status >= 500)
                  setConfirmingBatch(true);
                else if (failure.status !== 429) setConfirmingBatch(false);
                throw failure;
              }
              setConfirmingBatch(false);
              const rows = files.map((draft, index): UploadRow => {
                const episode = result.episodes[index];
                if (!episode)
                  throw new Error('分集创建结果不完整，请刷新列表。');
                return {
                  episode,
                  draft,
                  upload: createFileUpload(draft.file, 'video', episode.id),
                  submitted: false,
                  error: '',
                };
              });
              setUploads(rows);
              onRefresh();
              await uploadRemaining(rows);
            }
          } catch (failure) {
            setError(errorText(failure));
          } finally {
            setActive(null);
            setBusy(false);
            onBusyChange(false);
          }
        }}
      >
        {error && <Notice error>{error}</Notice>}
        {uploads ? (
          <>
            <p aria-live="polite">
              已创建 {uploads.length} 集 · {submittedCount} 个原片已提交处理
            </p>
            <ol className="episode-editor-list">
              {uploads.map(
                ({ episode, draft, submitted, error: uploadError }) => (
                  <li key={episode.id} className="episode-editor-row">
                    <strong>第 {episode.episodeNo} 集</strong>
                    <div className="episode-editor-title">
                      <b>{draft.title}</b>
                      <small className="muted">{draft.file.name}</small>
                      {active?.id === episode.id ? (
                        <UploadProgress progress={active.progress} />
                      ) : uploadError ? (
                        <p className="error-text">上传失败 · {uploadError}</p>
                      ) : (
                        <p className="muted">
                          {submitted ? '已提交处理' : '等待上传'}
                        </p>
                      )}
                    </div>
                  </li>
                ),
              )}
            </ol>
          </>
        ) : (
          <fieldset
            className="episode-editor-fields"
            disabled={busy || confirmingBatch}
          >
            {capacity > 0 ? (
              <label
                className="dropzone episode-batch-picker"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  addFiles(Array.from(event.dataTransfer.files));
                }}
              >
                <Icon name="cloud-upload" size={28} />
                <b>{files.length ? '继续添加原片' : '选择或拖入视频原片'}</b>
                <p>MP4 / MOV · 单个最大 2 GB · 每批最多 {capacity} 个</p>
                <input
                  type="file"
                  aria-label="选择视频原片"
                  accept={videoTypes}
                  multiple
                  disabled={files.length >= capacity}
                  onChange={(event) => {
                    addFiles(Array.from(event.target.files ?? []));
                    event.target.value = '';
                  }}
                />
              </label>
            ) : (
              <Notice>本剧已达到可追加的分集上限。</Notice>
            )}
            {fileError && <Notice error>{fileError}</Notice>}
            {files.length > 0 && (
              <>
                <p className="muted">
                  已选 {files.length}{' '}
                  个文件。可修改标题，拖动手柄调整顺序，集号按列表接续。
                </p>
                <EpisodeOrderFields
                  rows={files}
                  onChange={setFiles}
                  removable
                />
              </>
            )}
          </fieldset>
        )}
        {confirmingBatch && (
          <Notice>暂时无法确认本批是否已创建，重试时会继续同一批分集。</Notice>
        )}
        <div className="modal-actions">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            {uploads ? '返回分集列表' : '取消'}
          </Button>
          <Button type="submit" disabled={busy || (!uploads && !files.length)}>
            {uploads
              ? busy
                ? '上传中…'
                : '重试失败项'
              : busy
                ? '创建中…'
                : confirmingBatch
                  ? '重试本批'
                  : files.length
                    ? `添加并上传 ${files.length} 集`
                    : '添加并上传'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function EditEpisodeDialog({
  dramaId,
  episodes,
  onClose,
  onBusyChange,
  onFinish,
}: {
  dramaId: string;
  episodes: Episode[];
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
  onFinish: (text: string) => void;
}) {
  const [original] = useState(() =>
    episodes.map(({ id, title, rowVersion, episodeNo }) => ({
      id,
      title,
      rowVersion,
      episodeNo,
    })),
  );
  const [rows, setRows] = useState(original);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = rows.some((row, index) => {
    const previous = original[index];
    return row.id !== previous?.id || row.title.trim() !== previous?.title;
  });
  return (
    <Modal title="编辑分集名称与顺序" onClose={onClose} wide>
      <form
        className="form-stack"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || !changed) return;
          const entries = rows.map(({ id, rowVersion, title }) => ({
            id,
            rowVersion,
            title: title.trim(),
          }));
          if (entries.some((entry) => !entry.title)) {
            setError('请填写每集的标题。');
            return;
          }
          setBusy(true);
          onBusyChange(true);
          setError('');
          try {
            await api('/dramas/' + dramaId + '/episodes', {
              method: 'PATCH',
              body: { episodes: entries },
            });
            onFinish('分集名称与顺序已保存。');
          } catch (failure) {
            setError(errorText(failure));
          } finally {
            setBusy(false);
            onBusyChange(false);
          }
        }}
      >
        <p className="muted">
          可直接修改标题，拖动手柄调整集号。保存后，已发布分集的名称与顺序也会更新。
        </p>
        {error && <Notice error>{error}</Notice>}
        <fieldset className="episode-editor-fields" disabled={busy}>
          <EpisodeOrderFields
            rows={rows}
            numbers={original.map((row) => row.episodeNo)}
            onChange={setRows}
          />
        </fieldset>
        <div className="modal-actions">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            取消
          </Button>
          <Button type="submit" disabled={busy || !changed}>
            {busy ? '保存中…' : '保存修改'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function DeleteEpisodeDialog({
  dramaId,
  episodes,
  canPublish,
  onClose,
  onBusyChange,
  onRefresh,
  onFinish,
}: {
  dramaId: string;
  episodes: Episode[];
  canPublish: boolean;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
  onFinish: (text: string) => void;
}) {
  const [original] = useState(episodes);
  const [selected, setSelected] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const requestKey = useRef<string | null>(null);
  const selectable = original.filter(
    (episode) => canPublish || episode.status !== 'published',
  );
  const allSelected =
    selectable.length > 0 && selected.size === selectable.length;
  const removesPublished = original.some(
    (episode) => selected.has(episode.id) && episode.status === 'published',
  );
  const select = (ids: Set<string>) => {
    requestKey.current = null;
    setError('');
    setSelected(ids);
  };

  return (
    <Modal title="批量删除分集" onClose={onClose} wide>
      <form
        className="form-stack"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || stale || !selected.size) return;
          setBusy(true);
          onBusyChange(true);
          setError('');
          try {
            requestKey.current ??= crypto.randomUUID();
            const result = await api<DeletedEpisodeBatch>(
              '/dramas/' + dramaId + '/episodes/batch',
              {
                method: 'DELETE',
                key: requestKey.current,
                body: {
                  episodes: original
                    .filter(({ id }) => selected.has(id))
                    .map(({ id, rowVersion }) => ({ id, rowVersion })),
                },
              },
            );
            onFinish(
              `已删除 ${result.deletedCount} 集，剩余分集已按原顺序重新编号。${result.dramaOffline ? '剧目已下架。' : ''}`,
            );
          } catch (failure) {
            setError(errorText(failure));
            setStale(failure instanceof RequestError && failure.status === 409);
          } finally {
            setBusy(false);
            onBusyChange(false);
          }
        }}
      >
        <p className="muted">
          勾选要删除的分集。剩余分集将按原顺序从第 1 集连续编号。
        </p>
        {removesPublished && (
          <Notice>
            已发布的分集删除后将停止播放。删除最后一集已发布分集会下架剧目。
          </Notice>
        )}
        {error && <Notice error>{error}</Notice>}
        <fieldset
          className="episode-editor-fields"
          disabled={busy || stale}
          aria-label="选择要删除的分集"
        >
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() =>
                select(
                  new Set(allSelected ? [] : selectable.map(({ id }) => id)),
                )
              }
            />
            全选可删除分集
          </label>
          <ul className="episode-editor-list episode-order-list">
            {original.map((episode) => (
              <li key={episode.id}>
                <label className="checkbox-row episode-delete-row">
                  <input
                    type="checkbox"
                    disabled={episode.status === 'published' && !canPublish}
                    checked={selected.has(episode.id)}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.target.checked) next.add(episode.id);
                      else next.delete(episode.id);
                      select(next);
                    }}
                  />
                  <span>
                    第 {episode.episodeNo} 集 · {episode.title}
                  </span>
                  <Badge status={episode.status} />
                </label>
              </li>
            ))}
          </ul>
          {selectable.length !== original.length && (
            <p className="muted">删除已发布分集需要发布权限。</p>
          )}
        </fieldset>
        <div className="modal-actions">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </Button>
          {stale ? (
            <Button type="button" onClick={onRefresh}>
              刷新分集列表
            </Button>
          ) : (
            <Button
              type="submit"
              variant="danger"
              disabled={busy || !selected.size}
            >
              {busy
                ? '删除中…'
                : selected.size
                  ? `确认删除 ${selected.size} 集`
                  : '确认删除'}
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
}
