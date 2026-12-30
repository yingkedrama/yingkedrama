'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Episode, ReturnedEpisode } from '@shortvideo/contracts';
import { api, createFileUpload, errorText } from '../lib/client';
import { HlsPreview } from './hls-preview';
import { Button, Field, Icon, Notice } from './ui';

export function needsReview(episode: Episode) {
  return Boolean(
    !episode.scheduledApproved &&
      episode.candidateVersionId &&
      episode.versionStatus === 'ready' &&
      (episode.candidateVersionId !== episode.activeMediaVersionId ||
        episode.status !== 'published'),
  );
}

export function VideoFileField({
  file,
  disabled,
  required,
  onChange,
}: {
  file: File | null;
  disabled: boolean;
  required: boolean;
  onChange: (file: File | null) => void;
}) {
  return (
    <label className="dropzone">
      <Icon name="cloud-upload" size={32} />
      <b>{file?.name ?? '选择要上传的视频原片'}</b>
      <p>MP4 / MOV · 单个文件最大 2 GB</p>
      <input
        type="file"
        aria-label="选择视频原片"
        accept="video/mp4,video/quicktime,.mp4,.mov"
        required={required}
        disabled={disabled}
        onChange={(e) => onChange(e.target.files?.[0] ?? null)}
      />
    </label>
  );
}

export function UploadProgress({ progress }: { progress: number }) {
  return (
    <div className="upload-progress" aria-live="polite">
      <progress aria-label="上传进度" max={100} value={progress} />
      <p>
        {progress < 94
          ? `上传中 ${progress}%`
          : progress < 95
            ? '正在等待存储确认…'
            : '上传完成，正在提交处理…'}
      </p>
    </div>
  );
}

export function EpisodeUploadForm({
  episodeId,
  disabled,
  fields,
  onUploaded,
  onBusyChange,
}: {
  episodeId: string;
  disabled: boolean;
  fields?: (busy: boolean) => ReactNode;
  onUploaded: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [fileVersion, setFileVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const attempt = useRef<{
    file: File;
    episodeId: string;
    run: ReturnType<typeof createFileUpload>;
  } | null>(null);
  return (
    <form
      className="upload-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || disabled || !file || !episodeId) return;
        setBusy(true);
        onBusyChange?.(true);
        setProgress(0);
        setError('');
        try {
          if (
            attempt.current?.file !== file ||
            attempt.current.episodeId !== episodeId
          )
            attempt.current = {
              file,
              episodeId,
              run: createFileUpload(file, 'video', episodeId),
            };
          await attempt.current.run(setProgress);
          attempt.current = null;
          setFile(null);
          setFileVersion((version) => version + 1);
          onUploaded();
        } catch (uploadError) {
          setError(errorText(uploadError));
        } finally {
          setBusy(false);
          onBusyChange?.(false);
        }
      }}
    >
      {fields?.(busy)}
      {error && <Notice error>{error}</Notice>}
      <VideoFileField
        key={fileVersion}
        file={file}
        onChange={setFile}
        disabled={busy}
        required
      />
      {busy && <UploadProgress progress={progress} />}
      <div className="actions">
        <Button
          type="submit"
          icon="cloud-upload"
          disabled={busy || disabled || !file || !episodeId}
        >
          {busy ? '上传与核验中…' : '开始上传'}
        </Button>
      </div>
    </form>
  );
}

const reviewChecks = [
  '画面清晰、方向正确，无黑屏或花屏',
  '声音正常，音画同步',
  '字幕正确，无错字、遮挡或缺失',
  '集号、剧名与内容对应正确',
];

export function EpisodeReturnForm({
  episode,
  versionId,
  onCancel,
  onReturned,
  onBusyChange,
}: {
  episode: Episode;
  versionId: string;
  onCancel: () => void;
  onReturned: (result: ReturnedEpisode) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [rowVersion] = useState(episode.rowVersion);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ reason: string; key: string } | null>(null);
  const active = episode.activeMediaVersionId === versionId;
  return (
    <form
      className="form-stack"
      onSubmit={async (event) => {
        event.preventDefault();
        const text = reason.trim();
        if (busy || !text) return;
        if (attempt.current?.reason !== text)
          attempt.current = { reason: text, key: crypto.randomUUID() };
        setBusy(true);
        onBusyChange?.(true);
        setError('');
        try {
          onReturned(
            await api<ReturnedEpisode>('/episodes/' + episode.id + '/return', {
              method: 'POST',
              key: attempt.current.key,
              body: { rowVersion, versionId, reason: text },
            }),
          );
        } catch (failure) {
          setError(errorText(failure));
        } finally {
          setBusy(false);
          onBusyChange?.(false);
        }
      }}
    >
      <p>
        {active
          ? '打回当前已发布成片后，本集将停止播放。如果这是最后一集已发布内容，剧目也会下架。'
          : episode.activeMediaVersionId
            ? '打回待验收版本后，观众仍可播放当前已发布成片。'
            : '打回后，创作者可以根据原因修改并重新上传。'}
      </p>
      <Field label="打回原因（创作者可见）">
        <textarea
          rows={3}
          value={reason}
          maxLength={1000}
          required
          disabled={busy}
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
      {error && <Notice error>{error}</Notice>}
      <div className="modal-actions">
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </Button>
        <Button
          type="submit"
          variant="danger"
          disabled={busy || !reason.trim()}
        >
          {busy ? '提交中…' : '确认打回'}
        </Button>
      </div>
    </form>
  );
}

export function EpisodeReview({
  episode,
  versionId,
  hasCover,
  onPublished,
  onReturned,
  onBusyChange,
}: {
  episode: Episode;
  versionId: string;
  hasCover?: boolean;
  onPublished: () => void;
  onReturned: (result: ReturnedEpisode) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [preview, setPreview] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [previewNonce, setPreviewNonce] = useState(0);
  const [checks, setChecks] = useState(reviewChecks.map(() => false));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [returning, setReturning] = useState(false);
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const currentVersion =
    episode.candidateVersionId === versionId && needsReview(episode);
  useEffect(() => {
    const controller = new AbortController();
    api<{ url: string }>('/versions/' + versionId + '/preview', {
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) setPreview(data.url);
      })
      .catch((previewFailure) => {
        if (!controller.signal.aborted)
          setPreviewError(errorText(previewFailure));
      });
    return () => controller.abort();
  }, [versionId, previewNonce]);

  return (
    <div className="review-main">
      <div className="video-preview">
        {preview ? (
          <HlsPreview
            url={preview}
            onError={() =>
              setPreviewError('播放链接可能已过期，请重新获取预览')
            }
          />
        ) : (
          !previewError && <p>正在获取安全预览…</p>
        )}
        {previewError && (
          <div className="video-error">
            <p>{previewError}</p>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setPreview('');
                setPreviewError('');
                setPreviewNonce((n) => n + 1);
              }}
            >
              重新加载预览
            </Button>
          </div>
        )}
      </div>
      {returning ? (
        <EpisodeReturnForm
          episode={episode}
          versionId={versionId}
          onCancel={() => setReturning(false)}
          onReturned={(result) => {
            setSubmitted(true);
            setReturning(false);
            onReturned(result);
          }}
          onBusyChange={(value) => {
            setBusy(value);
            onBusyChange?.(value);
          }}
        />
      ) : (
        <form
          className="review-checks"
          onSubmit={async (event) => {
            event.preventDefault();
            if (
              busy ||
              submitted ||
              !currentVersion ||
              hasCover === false ||
              !checks.every(Boolean) ||
              !preview ||
              previewError
            )
              return;
            const body = {
              rowVersion: episode.rowVersion,
              versionId,
              checks,
              note,
            };
            const payload = JSON.stringify(body);
            if (attempt.current?.payload !== payload)
              attempt.current = { payload, key: crypto.randomUUID() };
            setBusy(true);
            onBusyChange?.(true);
            setError('');
            try {
              await api('/episodes/' + episode.id + '/publish', {
                method: 'POST',
                key: attempt.current.key,
                body,
              });
              setSubmitted(true);
              onPublished();
            } catch (publishError) {
              setError(errorText(publishError));
            } finally {
              setBusy(false);
              onBusyChange?.(false);
            }
          }}
        >
          <h3>上线前检查</h3>
          <p className="muted">请完整预览本集，确认画面、声音、字幕和集号。</p>
          {reviewChecks.map((label, index) => (
            <label className="checkbox-row" key={label}>
              <input
                type="checkbox"
                checked={checks[index] ?? false}
                disabled={busy}
                onChange={(event) =>
                  setChecks((values) =>
                    values.map((value, i) =>
                      i === index ? event.target.checked : value,
                    ),
                  )
                }
              />
              {label}
            </label>
          ))}
          <Field label="验收备注（选填）">
            <textarea
              rows={2}
              value={note}
              disabled={busy}
              onChange={(event) => setNote(event.target.value)}
              maxLength={1000}
            />
          </Field>
          {error && <Notice error>{error}</Notice>}
          {!currentVersion && (
            <Notice error>待验收版本已变化，请重新打开验收。</Notice>
          )}
          {hasCover === false && (
            <Notice error>请先在剧目资料中设置封面。</Notice>
          )}
          <p>
            当前观看规则 ·{' '}
            {episode.accessPolicy === 'paid' ? '付费观看' : '免费观看'}
          </p>
          <p className="muted">
            {episode.scheduledAt && Date.parse(episode.scheduledAt) > Date.now()
              ? '验收通过后，将于 ' +
                new Date(episode.scheduledAt).toLocaleString() +
                ' 发布。'
              : episode.activeMediaVersionId
                ? '发布后，新的播放请求将使用本次验收的成片。'
                : '发布后，观众即可按本集的观看规则播放。'}
          </p>
          <div className="modal-actions">
            <Button
              type="button"
              variant="danger"
              disabled={busy || submitted || !currentVersion}
              onClick={() => setReturning(true)}
            >
              打回视频
            </Button>
            <Button
              type="submit"
              icon="check"
              disabled={
                busy ||
                submitted ||
                !currentVersion ||
                hasCover === false ||
                !checks.every(Boolean) ||
                !preview ||
                !!previewError
              }
            >
              {busy
                ? '提交中…'
                : episode.scheduledAt &&
                    Date.parse(episode.scheduledAt) > Date.now()
                  ? '通过验收并定时发布'
                  : '确认发布本集'}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
