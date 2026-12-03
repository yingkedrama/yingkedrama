'use client';

import { useRef, useState } from 'react';
import {
  maxDramaEpisodes,
  maxEpisodeBatch,
  maxEpisodeNo,
} from '@shortvideo/contracts';
import type { CreatedEpisode, Episode } from '@shortvideo/contracts';
import { api, createFileUpload, errorText, RequestError } from '../lib/client';
import { UploadProgress } from './episode-media';
import { Button, Field, Icon, Modal, Notice } from './ui';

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
  const move = (from: number, to: number) => {
    const row = rows[from];
    if (!row || to < 0 || to >= rows.length) return;
    const next = [...rows];
    next.splice(from, 1);
    next.splice(to, 0, row);
    onChange(next);
  };
  return (
    <ol className="episode-editor-list">
      {rows.map((row, index) => {
        const label = numbers ? `第 ${numbers[index]} 集` : `顺序 ${index + 1}`;
        return (
          <li key={row.id} className="episode-editor-row">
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
            <div className="episode-editor-actions">
              <Button
                type="button"
                variant="secondary"
                aria-label={label + '上移'}
                title="上移"
                disabled={index === 0}
                onClick={() => move(index, index - 1)}
              >
                ↑
              </Button>
              <Button
                type="button"
                variant="secondary"
                aria-label={label + '下移'}
                title="下移"
                disabled={index === rows.length - 1}
                onClick={() => move(index, index + 1)}
              >
                ↓
              </Button>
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
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function AddEpisodeDialog({
  dramaId,
  episodes,
  canUploadNow,
  onClose,
  onBusyChange,
  onRefresh,
  onFinish,
}: {
  dramaId: string;
  episodes: Episode[];
  canUploadNow: boolean;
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
  const endpoint = '/dramas/' + dramaId + '/episodes';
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
          if (busy) return;
          const form = new FormData(event.currentTarget);
          setBusy(true);
          onBusyChange(true);
          setError('');
          try {
            if (uploads) {
              await uploadRemaining(uploads);
            } else if (files.length) {
              const body = { titles: files.map((row) => row.title.trim()) };
              if (body.titles.some((title) => !title))
                throw new Error('请填写每集的标题。');
              let result: { episodes: CreatedEpisode[] };
              try {
                result = await api(endpoint + '/batch', {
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
            } else {
              const episodeNo = Number(form.get('episodeNo'));
              const title = String(form.get('title') ?? '').trim();
              if (!title) throw new Error('请填写分集标题。');
              const body = { episodeNo, title };
              await api(endpoint, { method: 'POST', key: keyFor(body), body });
              onFinish(`第 ${episodeNo} 集已添加。`);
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
            {canUploadNow && capacity > 0 && (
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
            )}
            {fileError && <Notice error>{fileError}</Notice>}
            {files.length ? (
              <>
                <p className="muted">
                  已选 {files.length}{' '}
                  个文件，可修改标题并上移或下移。分集将按列表顺序接续编号。
                </p>
                <EpisodeOrderFields
                  rows={files}
                  onChange={setFiles}
                  removable
                />
              </>
            ) : (
              <div className="form-row">
                <Field label="集号">
                  <input
                    type="number"
                    name="episodeNo"
                    min={1}
                    max={maxEpisodeNo}
                    defaultValue={Math.min(maxEpisodeNo, lastEpisodeNo + 1)}
                    required
                  />
                </Field>
                <Field label="分集标题">
                  <input name="title" maxLength={150} required />
                </Field>
              </div>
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
          <Button type="submit" disabled={busy}>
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
                    : '添加分集'}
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
          可直接修改标题，用上移和下移调整集号。保存后，已发布分集的名称与顺序也会更新。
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
