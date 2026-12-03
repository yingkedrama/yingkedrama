'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type {
  AdminDrama,
  Episode,
  Product,
  Session,
} from '@shortvideo/contracts';
import {
  api,
  duration,
  errorText,
  uploadFile,
  useResource,
} from '../../lib/client';
import { can } from '../admin-app';
import {
  EpisodeReview,
  EpisodeUploadForm,
  UploadProgress,
  VideoFileField,
  needsReview,
} from '../episode-media';
import { money, ProductPriceForm } from '../product-price-form';
import {
  Badge,
  Button,
  Cover,
  Field,
  Modal,
  Notice,
  PageHeader,
  State,
} from '../ui';
import { DramaForm } from './content';

type WorkspaceDialog =
  | { type: 'edit' | 'add' | 'offline' }
  | { type: 'upload'; episodeId: string }
  | { type: 'review'; episodeId: string; versionId: string }
  | { type: 'price'; episodeId: string | null };

export function DramaEditor({ id, session }: { id: string; session: Session }) {
  const canEdit = can(session, 'content:write');
  const canUpload = can(session, 'media:upload');
  const canPublish = can(session, 'content:publish');
  const canPrice = can(session, 'commerce:write');
  const drama = useResource<AdminDrama>('/dramas/' + id);
  const episodes = useResource<Episode[]>(
    '/episodes?dramaId=' + id,
    canUpload || canPublish ? 10000 : 0,
  );
  const products = useResource<Product[]>(
    canPrice ? '/commerce/products?dramaId=' + id : null,
  );
  const capabilities = useResource<{ enabled: boolean }>(
    canPrice ? '/commerce/products/capabilities' : null,
  );
  const [dialog, setDialog] = useState<WorkspaceDialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [retryingJob, setRetryingJob] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    text: string;
    error?: boolean;
  } | null>(null);
  const dramaData = drama.data;
  const episodeList = episodes.data;
  const episodesLoaded = Boolean(episodeList);
  const dramaLoaded = Boolean(dramaData);
  const selectedEpisode =
    dialog && 'episodeId' in dialog
      ? episodeList?.find((episode) => episode.id === dialog.episodeId)
      : undefined;
  const readyCount = episodeList?.filter(needsReview).length ?? 0;
  const processingCount =
    episodeList?.filter(
      (episode) =>
        episode.jobStatus === 'pending' ||
        episode.jobStatus === 'queued' ||
        episode.jobStatus === 'running',
    ).length ?? 0;
  const pricesLoaded = Boolean(products.data) && !products.error;
  const productsByEpisode = new Map(
    products.data?.map((product) => [product.episodeId, product]),
  );
  const dramaProduct = productsByEpisode.get(null);

  useEffect(() => {
    if (
      !dramaLoaded ||
      !episodesLoaded ||
      !window.location.hash.startsWith('#episode-')
    )
      return;
    document
      .getElementById(window.location.hash.slice(1))
      ?.scrollIntoView({ block: 'center' });
  }, [dramaLoaded, episodesLoaded]);

  const open = (next: WorkspaceDialog) => {
    setFeedback(null);
    setDialog(next);
  };
  const close = () => {
    if (!busy) setDialog(null);
  };
  const refreshContent = () => {
    drama.reload();
    episodes.reload();
  };
  const completed = (text: string) => {
    setDialog(null);
    setFeedback({ text });
    refreshContent();
  };

  return (
    <>
      <Link className="back-link" href="/dramas">
        ← 剧集管理
      </Link>
      <PageHeader
        title={dramaData?.title ?? '剧目详情'}
        subtitle={
          dramaData
            ? `${dramaData.categoryName ?? '未分类'} · 已发布 ${dramaData.publishedCount} / ${dramaData.episodeCount} 集`
            : ''
        }
      >
        {canEdit && dramaData && (
          <Button variant="secondary" onClick={() => open({ type: 'edit' })}>
            编辑资料
          </Button>
        )}
        {canPublish && dramaData?.status === 'published' && (
          <Button variant="danger" onClick={() => open({ type: 'offline' })}>
            下架剧目
          </Button>
        )}
      </PageHeader>
      {feedback && (
        <Notice error={Boolean(feedback.error)}>{feedback.text}</Notice>
      )}
      <State loading={drama.loading} error={drama.error} retry={drama.reload}>
        {dramaData && (
          <div className={'drama-workspace' + (canPrice ? ' has-pricing' : '')}>
            <section className="panel drama-summary" aria-label="剧目资料">
              <Cover url={dramaData.coverUrl} title={dramaData.title} />
              <div>
                <Badge status={dramaData.status} />
                <p>{dramaData.summary || '尚未填写剧情简介'}</p>
                <small>
                  {dramaData.creatorUserId
                    ? '创作者 · ' +
                      (dramaData.creatorName || dramaData.creatorUserId)
                    : '尚未绑定创作者'}
                </small>
              </div>
            </section>

            {canPrice && (
              <section className="panel drama-pricing">
                <div className="panel-heading">
                  <div>
                    <h2>整剧定价</h2>
                    <p className="muted">
                      整剧商品包含本剧后续发布的分集。单集定价和观看规则在分集行设置。
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    disabled={!pricesLoaded}
                    onClick={() => open({ type: 'price', episodeId: null })}
                  >
                    {dramaProduct ? '编辑整剧价格' : '设置整剧价格'}
                  </Button>
                </div>
                <State
                  loading={products.loading}
                  error={products.error}
                  retry={products.reload}
                >
                  <PriceSummary product={dramaProduct} />
                </State>
                {capabilities.error ? (
                  <div className="actions">
                    <span className="error-text">{capabilities.error}</span>
                    <Button variant="ghost" onClick={capabilities.reload}>
                      重试渠道查询
                    </Button>
                  </div>
                ) : (
                  capabilities.data &&
                  !capabilities.data.enabled && (
                    <p className="muted">
                      可先保存价格，配置支付渠道后再启用付费观看。
                      {session.actor.role === 'system_admin' && (
                        <>
                          {' '}
                          <Link href="/payment-settings">支付渠道设置</Link>
                        </>
                      )}
                    </p>
                  )
                )}
              </section>
            )}

            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h2>分集与发布</h2>
                  {episodeList && (canUpload || canPublish) && (
                    <p className="muted">
                      {processingCount} 集处理中 · {readyCount} 集待验收
                    </p>
                  )}
                </div>
                <div className="actions">
                  <Button
                    variant="ghost"
                    icon="refresh-cw"
                    onClick={refreshContent}
                  >
                    刷新
                  </Button>
                  {canEdit && (
                    <Button icon="plus" onClick={() => open({ type: 'add' })}>
                      添加分集
                    </Button>
                  )}
                </div>
              </div>
              {canUpload && !dramaData.creatorUserId && (
                <Notice>
                  上传原片前须绑定创作者。
                  {canEdit && (
                    <Button
                      variant="ghost"
                      onClick={() => open({ type: 'edit' })}
                    >
                      绑定创作者
                    </Button>
                  )}
                </Notice>
              )}
              {canPublish && !dramaData.coverAssetId && (
                <Notice>
                  发布前须设置剧目封面。
                  {canEdit && (
                    <Button
                      variant="ghost"
                      onClick={() => open({ type: 'edit' })}
                    >
                      设置封面
                    </Button>
                  )}
                </Notice>
              )}
              {episodeList && episodes.error && (
                <Notice error>{episodes.error}</Notice>
              )}
              <State
                loading={episodes.loading}
                error={episodeList ? '' : episodes.error}
                retry={episodes.reload}
                empty={episodeList?.length === 0}
                emptyTitle="还没有分集"
                emptyText={
                  canEdit
                    ? '添加第一集后即可管理原片和观看规则。'
                    : '剧目添加分集后会显示在这里。'
                }
              >
                <div className="table-wrap">
                  <table className="drama-episodes">
                    <thead>
                      <tr>
                        <th>分集</th>
                        <th>内容状态</th>
                        <th>原片处理</th>
                        <th>观看与价格</th>
                        {(canUpload || canPublish || canPrice) && <th>操作</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {episodeList?.map((episode) => {
                        const review = needsReview(episode);
                        const versionId = episode.candidateVersionId;
                        const jobId = episode.jobId;
                        return (
                          <tr key={episode.id} id={'episode-' + episode.id}>
                            <td>
                              <b>第 {episode.episodeNo} 集</b>
                              <p className="muted">{episode.title}</p>
                            </td>
                            <td>
                              <Badge status={episode.status} />
                            </td>
                            <td>
                              {review && episode.status !== 'review' ? (
                                <Badge status="review" />
                              ) : (
                                <Badge
                                  status={
                                    episode.jobStatus ??
                                    episode.versionStatus ??
                                    'draft'
                                  }
                                  label={
                                    episode.versionStatus || episode.jobStatus
                                      ? undefined
                                      : '待上传'
                                  }
                                />
                              )}
                              {episode.durationMs !== null && (
                                <p className="muted">
                                  {duration(episode.durationMs)}
                                </p>
                              )}
                              {episode.jobStatus === 'running' && (
                                <progress
                                  aria-label="处理进度"
                                  max={100}
                                  value={episode.progress}
                                />
                              )}
                              {episode.errorSummary && (
                                <small className="error-text">
                                  {episode.errorSummary}
                                </small>
                              )}
                            </td>
                            <td>
                              <span>
                                {episode.accessPolicy === 'paid'
                                  ? '付费观看'
                                  : '免费观看'}
                              </span>
                              {canPrice && pricesLoaded && (
                                <PriceSummary
                                  product={productsByEpisode.get(episode.id)}
                                />
                              )}
                            </td>
                            {(canUpload || canPublish || canPrice) && (
                              <td>
                                <div className="actions episode-actions">
                                  {canUpload && (
                                    <Button
                                      variant="ghost"
                                      disabled={
                                        !dramaData.creatorUserId ||
                                        !!episodes.error
                                      }
                                      onClick={() =>
                                        open({
                                          type: 'upload',
                                          episodeId: episode.id,
                                        })
                                      }
                                    >
                                      {episode.versionStatus
                                        ? '替换原片'
                                        : '上传原片'}
                                    </Button>
                                  )}
                                  {canUpload &&
                                    episode.jobStatus === 'failed' &&
                                    jobId && (
                                      <Button
                                        variant="ghost"
                                        disabled={retryingJob !== null}
                                        onClick={async () => {
                                          setRetryingJob(jobId);
                                          setFeedback(null);
                                          try {
                                            await api(
                                              '/jobs/' + jobId + '/retry',
                                              { method: 'POST' },
                                            );
                                            setFeedback({
                                              text: `第 ${episode.episodeNo} 集已重新提交处理。`,
                                            });
                                            episodes.reload();
                                          } catch (retryError) {
                                            setFeedback({
                                              text: errorText(retryError),
                                              error: true,
                                            });
                                          } finally {
                                            setRetryingJob(null);
                                          }
                                        }}
                                      >
                                        {retryingJob === jobId
                                          ? '提交中…'
                                          : '重新处理'}
                                      </Button>
                                    )}
                                  {canPrice && (
                                    <Button
                                      variant="ghost"
                                      disabled={
                                        !pricesLoaded || !!episodes.error
                                      }
                                      onClick={() =>
                                        open({
                                          type: 'price',
                                          episodeId: episode.id,
                                        })
                                      }
                                    >
                                      定价与观看规则
                                    </Button>
                                  )}
                                  {canPublish && review && versionId && (
                                    <Button
                                      variant="secondary"
                                      disabled={!!episodes.error}
                                      onClick={() =>
                                        open({
                                          type: 'review',
                                          episodeId: episode.id,
                                          versionId,
                                        })
                                      }
                                    >
                                      验收发布
                                    </Button>
                                  )}
                                </div>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </State>
            </section>
          </div>
        )}
      </State>

      {dialog?.type === 'edit' && dramaData && (
        <DramaForm
          drama={dramaData}
          canUploadCover={can(session, 'asset:write')}
          onClose={close}
          onSaved={() => completed('剧目资料已保存。')}
        />
      )}
      {dialog?.type === 'add' && (
        <AddEpisodeDialog
          dramaId={id}
          episodes={episodeList ?? []}
          canUploadNow={canUpload && Boolean(dramaData?.creatorUserId)}
          onClose={close}
          onBusyChange={setBusy}
          onCreated={refreshContent}
          onFinish={completed}
        />
      )}
      {dialog?.type === 'upload' && selectedEpisode && (
        <Modal
          title={`上传原片 · 第 ${selectedEpisode.episodeNo} 集`}
          onClose={close}
        >
          <EpisodeUploadForm
            episodeId={selectedEpisode.id}
            disabled={!dramaData?.creatorUserId}
            fields={() =>
              selectedEpisode.activeMediaVersionId ? (
                <Notice>新原片处理并验收发布后，将切换线上成片。</Notice>
              ) : null
            }
            onBusyChange={setBusy}
            onUploaded={() =>
              completed(`第 ${selectedEpisode.episodeNo} 集原片已提交处理。`)
            }
          />
        </Modal>
      )}
      {dialog?.type === 'review' && selectedEpisode && (
        <Modal
          title={`验收发布 · 第 ${selectedEpisode.episodeNo} 集`}
          onClose={close}
          wide
        >
          <EpisodeReview
            key={dialog.versionId}
            episode={selectedEpisode}
            versionId={dialog.versionId}
            hasCover={Boolean(dramaData?.coverAssetId)}
            onBusyChange={setBusy}
            onPublished={() =>
              completed(`第 ${selectedEpisode.episodeNo} 集已发布。`)
            }
          />
        </Modal>
      )}
      {dialog?.type === 'price' &&
        (dialog.episodeId === null || selectedEpisode) && (
          <PriceDialog
            dramaId={id}
            episode={selectedEpisode}
            product={productsByEpisode.get(dialog.episodeId) ?? null}
            paymentsEnabled={Boolean(capabilities.data?.enabled)}
            productError={products.error}
            reloadProducts={products.reload}
            onPolicySaved={episodes.reload}
            onClose={() => setDialog(null)}
          />
        )}
      {dialog?.type === 'offline' && dramaData && (
        <OfflineDialog
          drama={dramaData}
          onClose={() => setDialog(null)}
          onOffline={() => completed('剧目已下架。')}
        />
      )}
    </>
  );
}

function PriceSummary({ product }: { product: Product | undefined }) {
  if (!product) return <p className="muted">未设置商品</p>;
  return (
    <div className="price-summary">
      <Badge
        status={product.status}
        label={product.status === 'active' ? '售卖启用' : '售卖停用'}
      />
      {product.prices.map((price) => (
        <span key={price.id}>{money(price.amountMinor, price.currency)}</span>
      ))}
    </div>
  );
}

function PriceDialog({
  dramaId,
  episode,
  product,
  paymentsEnabled,
  productError,
  reloadProducts,
  onPolicySaved,
  onClose,
}: {
  dramaId: string;
  episode: Episode | undefined;
  product: Product | null;
  paymentsEnabled: boolean;
  productError: string;
  reloadProducts: () => void;
  onPolicySaved: () => void;
  onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [savedCurrency, setSavedCurrency] = useState<string>();
  const [policy, setPolicy] = useState(episode?.accessPolicy ?? 'free');
  const [policySaved, setPolicySaved] = useState<
    Episode['accessPolicy'] | null
  >(null);
  const [policyError, setPolicyError] = useState('');
  const episodeId = episode?.id;
  const effectivePolicy = policySaved ?? episode?.accessPolicy;

  return (
    <Modal
      title={
        episode ? `定价与观看规则 · 第 ${episode.episodeNo} 集` : '整剧定价'
      }
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <div className="form-stack price-dialog">
        {savedCurrency && <Notice>价格已保存。</Notice>}
        {productError && (
          <div className="actions">
            <Notice error>{productError}</Notice>
            <Button variant="secondary" onClick={reloadProducts}>
              重新加载价格
            </Button>
          </div>
        )}
        <ProductPriceForm
          key={product?.rowVersion ?? 'new'}
          product={product}
          initialCurrency={savedCurrency}
          target={{
            kind: episode ? 'episode' : 'drama',
            dramaId,
            episodeId: episodeId ?? null,
          }}
          disabled={saving || Boolean(productError)}
          onBusyChange={setSaving}
          onSaved={(currency) => {
            setSavedCurrency(currency);
            reloadProducts();
          }}
        />
        {episodeId && (
          <form
            className="form-stack price-access"
            onSubmit={async (event) => {
              event.preventDefault();
              if (
                saving ||
                policy === effectivePolicy ||
                (policy === 'paid' && !paymentsEnabled)
              )
                return;
              setSaving(true);
              setPolicyError('');
              try {
                await api('/commerce/products/episodes/' + episodeId, {
                  method: 'PUT',
                  body: { policy },
                });
                setPolicySaved(policy);
                onPolicySaved();
              } catch (saveError) {
                setPolicyError(errorText(saveError));
              } finally {
                setSaving(false);
              }
            }}
          >
            <Field label="观看规则">
              <select
                value={policy}
                disabled={saving}
                onChange={(event) =>
                  setPolicy(event.target.value === 'paid' ? 'paid' : 'free')
                }
              >
                <option value="free">免费观看</option>
                <option
                  value="paid"
                  disabled={!paymentsEnabled && effectivePolicy !== 'paid'}
                >
                  付费观看
                </option>
              </select>
            </Field>
            {!paymentsEnabled && (
              <p className="muted">付费观看需要配置可用支付渠道。</p>
            )}
            {policy === 'paid' && product?.status !== 'active' && (
              <p className="muted">如需单独售卖本集，请启用单集商品。</p>
            )}
            {policyError && <Notice error>{policyError}</Notice>}
            {policySaved && <Notice>观看规则已保存。</Notice>}
            <div className="actions">
              <Button
                type="submit"
                variant="secondary"
                disabled={
                  saving ||
                  policy === effectivePolicy ||
                  (policy === 'paid' && !paymentsEnabled)
                }
              >
                保存观看规则
              </Button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}

function AddEpisodeDialog({
  dramaId,
  episodes,
  canUploadNow,
  onClose,
  onBusyChange,
  onCreated,
  onFinish,
}: {
  dramaId: string;
  episodes: Episode[];
  canUploadNow: boolean;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
  onCreated: () => void;
  onFinish: (text: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [created, setCreated] = useState<{
    id: string;
    episodeNo: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const nextEpisodeNo = Math.min(
    10000,
    Math.max(0, ...episodes.map((episode) => episode.episodeNo)) + 1,
  );
  return (
    <Modal
      title={created ? `上传原片 · 第 ${created.episodeNo} 集` : '添加分集'}
      onClose={onClose}
    >
      <form
        className="form-stack"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const form = new FormData(event.currentTarget);
          let episode = created;
          setBusy(true);
          onBusyChange(true);
          setError('');
          try {
            if (!episode) {
              const episodeNo = Number(form.get('episodeNo'));
              const body = { episodeNo, title: form.get('title') };
              const payload = JSON.stringify(body);
              if (attempt.current?.body !== payload)
                attempt.current = { body: payload, key: crypto.randomUUID() };
              const result = await api<{ id: string }>(
                '/dramas/' + dramaId + '/episodes',
                {
                  method: 'POST',
                  key: attempt.current.key,
                  body,
                },
              );
              episode = { id: result.id, episodeNo };
              setCreated(episode);
              onCreated();
            }
            if (file && canUploadNow) {
              setProgress(0);
              await uploadFile(file, 'video', setProgress, episode.id);
              onFinish(`第 ${episode.episodeNo} 集已添加，原片已提交处理。`);
            } else {
              onFinish(`第 ${episode.episodeNo} 集已添加。`);
            }
          } catch (addError) {
            setError(errorText(addError));
          } finally {
            setProgress(null);
            setBusy(false);
            onBusyChange(false);
          }
        }}
      >
        {error && <Notice error>{error}</Notice>}
        {created ? (
          <Notice>分集已添加，可在这里再次上传原片。</Notice>
        ) : (
          <div className="form-row">
            <Field label="集号">
              <input
                type="number"
                name="episodeNo"
                min={1}
                max={10000}
                defaultValue={nextEpisodeNo}
                required
                disabled={busy}
              />
            </Field>
            <Field label="分集标题">
              <input name="title" maxLength={150} required disabled={busy} />
            </Field>
          </div>
        )}
        {canUploadNow && (
          <div>
            {!created && (
              <p className="muted">可同时选择原片，添加后自动上传。</p>
            )}
            <VideoFileField
              file={file}
              onChange={setFile}
              disabled={busy}
              required={Boolean(created)}
            />
          </div>
        )}
        {progress !== null && <UploadProgress progress={progress} />}
        <div className="modal-actions">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            {created ? '稍后上传' : '取消'}
          </Button>
          <Button type="submit" disabled={busy || (!!created && !file)}>
            {busy
              ? '提交中…'
              : created
                ? '重新上传'
                : file
                  ? '添加并上传'
                  : '添加分集'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function OfflineDialog({
  drama,
  onClose,
  onOffline,
}: {
  drama: AdminDrama;
  onClose: () => void;
  onOffline: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal
      title="确认下架剧目"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="form-stack">
        <p>下架《{drama.title}》将立即停止新的播放授权。</p>
        {error && <Notice error>{error}</Notice>}
        <div className="modal-actions">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                await api('/dramas/' + drama.id + '/offline', {
                  method: 'POST',
                  body: { rowVersion: drama.rowVersion },
                });
                onOffline();
              } catch (offlineError) {
                setError(errorText(offlineError));
              } finally {
                setBusy(false);
              }
            }}
          >
            确认下架
          </Button>
        </div>
      </div>
    </Modal>
  );
}
