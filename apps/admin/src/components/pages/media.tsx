'use client';
import { HlsPreview } from '../hls-preview';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type {
  AdminDrama,
  Asset,
  Drama,
  Episode,
  Page,
} from '@shortvideo/contracts';
import {
  api,
  useResource,
  uploadFile,
  errorText,
  dateText,
  duration,
} from '../../lib/client';
import {
  Badge,
  Button,
  Cover,
  Field,
  Icon,
  Modal,
  Notice,
  PageHeader,
  State,
} from '../ui';

export function Uploads() {
  const dramas = useResource<Page<Drama>>('/dramas?limit=100');
  const [dramaId, setDramaId] = useState(() =>
    typeof window !== 'undefined'
      ? (new URLSearchParams(window.location.search).get('dramaId') ?? '')
      : '',
  );
  const episodes = useResource<Episode[]>(
    dramaId ? '/episodes?dramaId=' + dramaId : '/episodes',
    5000,
  );
  const selectedDrama = useResource<AdminDrama>(
    dramaId ? '/dramas/' + dramaId : null,
  );
  const creatorBound = Boolean(selectedDrama.data?.creatorUserId);
  const [episodeId, setEpisodeId] = useState(''),
    [file, setFile] = useState<File | null>(null),
    [progress, setProgress] = useState(0),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <PageHeader
        title="上传与处理"
        subtitle="原片安全直传，处理完成后进入内容验收。"
      />
      <div className="workflow">
        <span className="active">01 选择分集</span>
        <Icon name="chevron-right" />
        <span>02 上传原片</span>
        <Icon name="chevron-right" />
        <span>03 自动处理</span>
        <Icon name="chevron-right" />
        <span>04 验收发布</span>
      </div>
      <section className="panel">
        <div className="panel-heading">
          <h2>上传原片</h2>
          <span className="muted">MP4 / MOV · 单个文件最大 2 GB</span>
        </div>
        {error && <Notice error>{error}</Notice>}
        {message && <Notice>{message}</Notice>}
        <form
          className="upload-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!file || !episodeId || !creatorBound) return;
            setBusy(true);
            setError('');
            setMessage('');
            setProgress(0);
            try {
              await uploadFile(file, 'video', setProgress, episodeId);
              setMessage('原片已核验，已创建处理任务。处理状态会自动更新。');
              setFile(null);
              if (input.current) input.current.value = '';
              episodes.reload();
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="form-row">
            <Field label="选择剧目">
              <select
                value={dramaId}
                required
                disabled={busy}
                onChange={(e) => {
                  setDramaId(e.target.value);
                  setEpisodeId('');
                }}
              >
                <option value="">请选择剧目</option>
                {selectedDrama.data &&
                  !dramas.data?.items.some((d) => d.id === dramaId) && (
                    <option value={dramaId}>{selectedDrama.data.title}</option>
                  )}
                {dramas.data?.items.map((d) => (
                  <option value={d.id} key={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="匹配分集">
              <select
                value={episodeId}
                required
                disabled={busy || !dramaId}
                onChange={(e) => setEpisodeId(e.target.value)}
              >
                <option value="">请选择分集</option>
                {episodes.data?.map((e) => (
                  <option value={e.id} key={e.id}>
                    第 {e.episodeNo} 集 · {e.title}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {selectedDrama.error && <Notice error>{selectedDrama.error}</Notice>}
          {selectedDrama.data &&
            (creatorBound ? (
              <p className="muted">
                创作者 · {selectedDrama.data.creatorName} ·{' '}
                {selectedDrama.data.creatorUserId}
              </p>
            ) : (
              <Notice>
                上传前请在 <Link href={'/dramas/' + dramaId}>剧目详情</Link>{' '}
                绑定创作者。
              </Notice>
            ))}
          <label className={'dropzone ' + (busy ? 'disabled' : '')}>
            <Icon name="cloud-upload" size={36} />
            <b>{file?.name ?? '选择要上传的视频原片'}</b>
            <p>请选择对应集号，上传后将自动核验并转码</p>
            <input
              ref={input}
              type="file"
              accept="video/mp4,video/quicktime,.mp4,.mov"
              required
              disabled={busy}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          {busy && (
            <div aria-live="polite">
              <progress max={100} value={progress} />
              <p>
                {progress < 95
                  ? `上传中 ${progress}%`
                  : '上传完成，正在核验文件…'}
              </p>
            </div>
          )}
          <div className="actions">
            <Button
              disabled={busy || !file || !episodeId || !creatorBound}
              icon="cloud-upload"
            >
              {busy ? '上传与核验中…' : '开始上传'}
            </Button>
            <span className="muted">
              重新上传会生成待验收内容，发布前保留现有成片。
            </span>
          </div>
        </form>
      </section>
      <section className="panel">
        <div className="panel-heading">
          <h2>处理队列</h2>
          <Button variant="ghost" icon="refresh-cw" onClick={episodes.reload}>
            刷新
          </Button>
        </div>
        <State
          loading={episodes.loading}
          error={episodes.error || dramas.error}
          retry={() => {
            episodes.reload();
            dramas.reload();
          }}
          empty={episodes.data?.length === 0}
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>剧目 / 分集</th>
                  <th>当前内容</th>
                  <th>最新处理状态</th>
                  <th>处理进度</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {episodes.data?.map((ep) => (
                  <tr key={ep.id}>
                    <td>
                      <b>{ep.dramaTitle}</b>
                      <p className="muted">
                        第 {ep.episodeNo} 集 · {ep.title}
                      </p>
                    </td>
                    <td>
                      <Badge status={ep.status} />
                    </td>
                    <td>
                      <Badge
                        status={ep.jobStatus ?? 'draft'}
                        label={!ep.jobStatus ? '待上传' : undefined}
                      />
                      {ep.errorSummary && (
                        <small className="error-text">{ep.errorSummary}</small>
                      )}
                    </td>
                    <td>
                      {ep.jobStatus ? (
                        <>
                          <progress value={ep.progress} max={100} />
                          <small>{ep.progress}%</small>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {ep.jobStatus === 'failed' && (
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setError('');
                            try {
                              await api('/jobs/' + ep.jobId + '/retry', {
                                method: 'POST',
                              });
                              episodes.reload();
                            } catch (e) {
                              setError(errorText(e));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          重新处理
                        </Button>
                      )}
                      {ep.versionStatus === 'ready' && (
                        <Link href={'/review?episodeId=' + ep.id}>
                          前往验收
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
      </section>
    </>
  );
}
export function Review() {
  const episodes = useResource<Episode[]>('/episodes', 10000);
  const [selected, setSelected] = useState(() =>
    typeof window !== 'undefined'
      ? (new URLSearchParams(window.location.search).get('episodeId') ?? '')
      : '',
  );
  const [checks, setChecks] = useState([false, false, false, false]),
    [note, setNote] = useState(''),
    [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const [preview, setPreview] = useState(''),
    [previewError, setPreviewError] = useState(''),
    [previewNonce, setPreviewNonce] = useState(0);
  const candidates =
    episodes.data?.filter(
      (e) =>
        e.candidateVersionId &&
        e.versionStatus === 'ready' &&
        (e.candidateVersionId !== e.activeMediaVersionId ||
          e.status !== 'published'),
    ) ?? [];
  const current = candidates.find((e) => e.id === selected) ?? candidates[0];
  const version = current?.candidateVersionId;
  useEffect(() => {
    setPreview('');
    setPreviewError('');
    setChecks([false, false, false, false]);
    setNote('');
    if (!version) return;
    const controller = new AbortController();
    api<{ url: string }>('/versions/' + version + '/preview', {
      signal: controller.signal,
    })
      .then((d) => setPreview(d.url))
      .catch((e) => {
        if (!controller.signal.aborted) setPreviewError(errorText(e));
      });
    return () => controller.abort();
  }, [version, previewNonce]);
  return (
    <>
      <PageHeader
        title="验收发布"
        subtitle="每一次上线前，都值得认真看一遍。"
      />
      {message && <Notice>{message}</Notice>}
      {error && <Notice error>{error}</Notice>}
      <State
        loading={episodes.loading}
        error={episodes.error}
        empty={candidates.length === 0}
        emptyTitle="暂时没有待验收内容"
        emptyText="转码完成后，新的分集会出现在这里。"
        retry={episodes.reload}
      >
        <div className="review-layout">
          <section className="panel review-queue">
            <h2>
              待验收分集 <span className="count">{candidates.length}</span>
            </h2>
            {candidates.map((e) => (
              <button
                key={e.id}
                className={
                  'review-item ' + (e.id === current?.id ? 'selected' : '')
                }
                onClick={() => {
                  setSelected(e.id);
                  setError('');
                  setMessage('');
                }}
              >
                <span>
                  <b>{e.dramaTitle}</b>
                  <small>
                    第 {e.episodeNo} 集 · {duration(e.durationMs)}
                  </small>
                </span>
                <Badge status="review" />
              </button>
            ))}
          </section>
          <section className="panel review-content">
            <div className="panel-heading">
              <h2>
                {current?.dramaTitle} · 第 {current?.episodeNo} 集
              </h2>
              <Badge status="ready" />
            </div>
            <div className="review-main">
              <div className="video-preview">
                {preview ? (
                  <HlsPreview
                    key={version}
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
                      onClick={() => setPreviewNonce((n) => n + 1)}
                    >
                      重新加载
                    </Button>
                  </div>
                )}
              </div>
              <div className="review-checks">
                <span className="eyebrow">上线前检查</span>
                <h3>确认内容，放心发布</h3>
                <p className="muted">请完整预览本集，并逐项确认。</p>
                {[
                  '画面清晰、方向正确，无黑屏或花屏',
                  '声音正常，音画同步',
                  '字幕正确，无错字、遮挡或缺失',
                  '集号、剧名与内容对应正确',
                ].map((label, i) => (
                  <label className="checkbox-row" key={label}>
                    <input
                      type="checkbox"
                      checked={checks[i] ?? false}
                      onChange={(e) =>
                        setChecks((c) =>
                          c.map((v, j) => (j === i ? e.target.checked : v)),
                        )
                      }
                    />
                    {label}
                  </label>
                ))}
                <Field label="验收备注（选填）">
                  <textarea
                    rows={3}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={1000}
                    placeholder="记录本次验收情况"
                  />
                </Field>
                <Notice>
                  验收通过后将切换至此成片版本。上传权限与发布权限独立管理。
                </Notice>
                <Button
                  icon="check"
                  disabled={
                    !checks.every(Boolean) || !preview || !!previewError
                  }
                  onClick={() => setConfirm(true)}
                >
                  验收通过，准备发布
                </Button>
              </div>
            </div>
          </section>
        </div>
      </State>
      {confirm && current && (
        <Modal title="确认发布这集内容？" onClose={() => setConfirm(false)}>
          <div className="form-stack">
            <div className="confirm-card">
              <Icon name="clipboard-check" size={32} />
              <h3>
                {current.dramaTitle} · 第 {current.episodeNo} 集
              </h3>
              <p>{current.title}</p>
              <code>版本 {current.candidateVersionId?.slice(0, 8)}</code>
            </div>
            <p>
              发布后，观众将能播放这一集。若已有线上版本，新授权将使用本次验收的成片。
            </p>
            {error && <Notice error>{error}</Notice>}
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setConfirm(false)}
              >
                再检查一下
              </Button>
              <Button
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  try {
                    await api('/episodes/' + current.id + '/publish', {
                      method: 'POST',
                      key: crypto.randomUUID(),
                      body: {
                        rowVersion: current.rowVersion,
                        versionId: current.candidateVersionId,
                        checks,
                        note,
                      },
                    });
                    setConfirm(false);
                    setMessage(
                      `《${current.dramaTitle}》第 ${current.episodeNo} 集已发布`,
                    );
                    episodes.reload();
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? '发布中…' : '确认发布'}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
export function Assets() {
  const list = useResource<Asset[]>('/assets');
  const [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(0),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [archiving, setArchiving] = useState<Asset | null>(null);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <PageHeader title="素材库" subtitle="让每一个封面，都成为故事的邀请。">
        <Button
          icon="plus"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          上传图片
        </Button>
        <input
          hidden
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            setBusy(true);
            setError('');
            setMessage('');
            try {
              await uploadFile(f, 'image', setProgress);
              setMessage('图片上传并核验完成');
              list.reload();
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy(false);
              e.target.value = '';
            }
          }}
        />
      </PageHeader>
      {error && <Notice error>{error}</Notice>}
      {message && <Notice>{message}</Notice>}
      {busy && (
        <Notice>
          正在上传与核验图片：{progress}%<progress value={progress} max={100} />
        </Notice>
      )}
      <p className="muted">
        支持 JPG / PNG / WebP，建议压缩到 3 MB
        以内以适配当前上传入口。仅未被引用的素材可归档。
      </p>
      <State
        loading={list.loading}
        error={list.error}
        retry={list.reload}
        empty={list.data?.length === 0}
        emptyTitle="还没有运营素材"
        emptyText="上传图片，用于剧目封面与首页轮播。"
      >
        <div className="asset-grid">
          {list.data?.map((a) => (
            <article className="panel asset-card" key={a.id}>
              <Cover url={a.url} title={a.name} />
              <div>
                <h3 title={a.name}>{a.name}</h3>
                <p>
                  {a.width} × {a.height} ·{' '}
                  {(Number(a.sizeBytes) / 1048576).toFixed(2)} MB
                </p>
                <small>
                  {dateText(a.createdAt)} · {a.referenceCount} 处引用
                </small>
                <div className="panel-heading">
                  <Badge status={a.status} />
                  <Button
                    variant="ghost"
                    disabled={a.referenceCount > 0 || a.status !== 'ready'}
                    onClick={() => setArchiving(a)}
                  >
                    归档
                  </Button>
                </div>
              </div>
            </article>
          ))}
        </div>
      </State>
      {archiving && (
        <Modal title="归档素材" onClose={() => setArchiving(null)}>
          <div className="form-stack">
            <p>将“{archiving.name}”移出可用素材。已被引用的素材无法归档。</p>
            {error && <Notice error>{error}</Notice>}
            <div className="modal-actions">
              <Button variant="secondary" onClick={() => setArchiving(null)}>
                取消
              </Button>
              <Button
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api('/assets/' + archiving.id + '/archive', {
                      method: 'POST',
                      body: { rowVersion: archiving.rowVersion },
                    });
                    setArchiving(null);
                    list.reload();
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                确认归档
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
