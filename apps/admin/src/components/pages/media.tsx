'use client';
import {
  EpisodeReview,
  EpisodeUploadForm,
  needsReview,
} from '../episode-media';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { TranscodeQueue } from '../transcode-queue';
import type {
  EpisodeReviewPage,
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
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState('');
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
        <EpisodeUploadForm
          episodeId={episodeId}
          disabled={!creatorBound || busy}
          onBusyChange={(uploading) => {
            setBusy(uploading);
            if (uploading) {
              setMessage('');
              setError('');
            }
          }}
          onUploaded={() => {
            setMessage('原片已提交处理。处理状态会自动更新。');
            episodes.reload();
          }}
          fields={(uploading) => (
            <>
              <div className="form-row">
                <Field label="选择剧目">
                  <select
                    value={dramaId}
                    required
                    disabled={uploading || busy}
                    onChange={(e) => {
                      setDramaId(e.target.value);
                      setEpisodeId('');
                    }}
                  >
                    <option value="">请选择剧目</option>
                    {selectedDrama.data &&
                      !dramas.data?.items.some((d) => d.id === dramaId) && (
                        <option value={dramaId}>
                          {selectedDrama.data.title}
                        </option>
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
                    disabled={uploading || busy || !dramaId}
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
              {selectedDrama.error && (
                <Notice error>{selectedDrama.error}</Notice>
              )}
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
            </>
          )}
        />
      </section>
      <TranscodeQueue />
      <section className="panel">
        <div className="panel-heading">
          <h2>分集处理状态</h2>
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
                      {needsReview(ep) && (
                        <Link
                          href={'/dramas/' + ep.dramaId + '#episode-' + ep.id}
                        >
                          打开剧目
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
  const [focus] = useState(() =>
    typeof window !== 'undefined'
      ? (new URLSearchParams(window.location.search).get('episodeId') ?? '')
      : '',
  );
  const [pages, setPages] = useState(['']);
  const after = pages.at(-1);
  const search = new URLSearchParams();
  if (after) search.set('after', after);
  if (focus) search.set('focus', focus);
  const episodes = useResource<EpisodeReviewPage>(
    '/reviews' + (search.size ? '?' + search : ''),
    10000,
  );
  const next = episodes.data?.nextCursor;
  const previous = () => setPages((stack) => stack.slice(0, -1));
  const [selected, setSelected] = useState(focus);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const candidates = episodes.data?.items ?? [];
  const current =
    candidates.find((episode) => episode.id === selected) ?? candidates[0];
  const version = current?.candidateVersionId;
  return (
    <>
      <PageHeader
        title="验收发布"
        subtitle="每一次上线前，都值得认真看一遍。"
      />
      {message && <Notice>{message}</Notice>}
      {after && !candidates.length && (
        <Button onClick={previous}>上一页</Button>
      )}
      <State
        loading={episodes.loading}
        error={episodes.error}
        empty={candidates.length === 0}
        emptyTitle="暂时没有待验收内容"
        emptyText={
          after
            ? '本页已完成，请返回上一页。'
            : '转码完成后，新的分集会出现在这里。'
        }
        retry={episodes.reload}
      >
        <div className="review-layout">
          <section className="panel review-queue">
            <h2>
              待验收分集 <span className="count">{episodes.data?.total}</span>
            </h2>
            {(after || next) && (
              <div className="modal-actions">
                <Button
                  variant="secondary"
                  disabled={!after || busy}
                  onClick={previous}
                >
                  上一页
                </Button>
                <Button
                  variant="secondary"
                  disabled={!next || busy}
                  onClick={() => next && setPages([...pages, next])}
                >
                  下一页
                </Button>
              </div>
            )}
            {candidates.map((e) => (
              <button
                key={e.id}
                className={
                  'review-item ' + (e.id === current?.id ? 'selected' : '')
                }
                disabled={busy}
                onClick={() => {
                  setSelected(e.id);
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
              {current && (
                <Link
                  href={'/dramas/' + current.dramaId + '#episode-' + current.id}
                >
                  打开剧目
                </Link>
              )}
            </div>
            {current && version && (
              <EpisodeReview
                key={current.id + ':' + version}
                episode={current}
                versionId={version}
                onBusyChange={setBusy}
                onPublished={() => {
                  setMessage(
                    `《${current.dramaTitle}》第 ${current.episodeNo} 集已通过验收`,
                  );
                  episodes.reload();
                }}
                onReturned={() => {
                  setMessage(
                    `《${current.dramaTitle}》第 ${current.episodeNo} 集待验收版本已打回`,
                  );
                  episodes.reload();
                }}
              />
            )}
          </section>
        </div>
      </State>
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
        支持 JPG / PNG / WebP，建议压缩到 3 MB 以内。剧目封面和榜单使用
        3:4，首页精选使用
        4:3。上传其他比例的原图请在剧目详情裁剪。仅未被引用的素材可归档。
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
