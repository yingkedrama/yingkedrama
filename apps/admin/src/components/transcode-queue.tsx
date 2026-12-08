'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type {
  TranscodeQueueItem,
  TranscodeQueueQuery,
  TranscodeQueueSnapshot,
} from '@shortvideo/contracts';
import { api, dateText, errorText, RequestError } from '../lib/client';
import { Badge, Button, Notice, PageHeader, State } from './ui';
import styles from './transcode-queue.module.css';

function useQueueSnapshot(path: string) {
  const [result, setResult] = useState<{
    path: string;
    data: TranscodeQueueSnapshot | null;
    error: string;
  }>({ path, data: null, error: '' });
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let disposed = false;
    let inFlight = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    async function load() {
      if (disposed || inFlight || document.visibilityState === 'hidden') return;
      clearTimeout(timer);
      inFlight = true;
      controller = new AbortController();
      let delay = 5000;
      try {
        const data = await api<TranscodeQueueSnapshot>(path, {
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(15000),
          ]),
        });
        failures = 0;
        if (!disposed) setResult({ path, data, error: '' });
      } catch (error) {
        failures++;
        delay = Math.max(
          Math.min(60000, 5000 * 2 ** Math.min(failures, 4)),
          error instanceof RequestError ? error.retryAfter * 1000 : 0,
        );
        if (!disposed)
          setResult((previous) => ({
            path,
            data: previous.path === path ? previous.data : null,
            error: errorText(error),
          }));
      } finally {
        inFlight = false;
        if (!disposed) timer = setTimeout(() => void load(), delay);
      }
    }
    const visible = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', visible);
    void load();
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', visible);
    };
  }, [path, revision]);
  return {
    data: result.path === path ? result.data : null,
    error: result.path === path ? result.error : '',
    refresh: () => refresh((value) => value + 1),
  };
}

export function queueStage(item: TranscodeQueueItem) {
  if (item.leaseExpired) return '处理租约过期，等待恢复';
  if (item.status === 'failed') return '处理失败';
  if (item.status === 'succeeded') return '处理完成';
  if (item.status !== 'running') return '等待处理';
  if (item.progress >= 80) return '上传加密成片与提交';
  if (item.progress >= 25) return '转码与生成加密 HLS';
  return '下载原片与检查媒体';
}

export function TranscodeQueue({
  standalone = false,
}: {
  standalone?: boolean;
}) {
  const [view, setView] = useState<TranscodeQueueQuery['view']>('active');
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const path = '/jobs/queue?view=' + view + (cursor ? '&cursor=' + cursor : '');
  const { data, error, refresh } = useQueueSnapshot(path);
  const counts = data?.counts;
  return (
    <>
      {standalone && (
        <PageHeader
          title="实时处理队列"
          subtitle="查看全站视频转码任务、当前阶段和等待位置。"
        />
      )}
      <section className={'panel ' + styles.queue} aria-label="实时处理队列">
        <div className="panel-heading">
          <div>
            <h2>全局处理队列</h2>
            <p className="muted">每 5 秒自动刷新 · 隐藏页面时暂停刷新</p>
          </div>
          <Button variant="ghost" icon="refresh-cw" onClick={refresh}>
            刷新
          </Button>
        </div>
        {error && (
          <Notice error>
            {error}。
            {data
              ? '以下保留上次快照，当前状态可能已变化；正在重试。'
              : '正在重试。'}
          </Notice>
        )}
        {data && (
          <>
            <div className={styles.metrics}>
              {[
                ['正在处理', counts?.running],
                ['等待处理', counts?.waiting],
                ['处理失败', counts?.failed],
                ['近 24 小时完成', counts?.completed24h],
              ].map(([label, count]) => (
                <div key={label}>
                  <span>{label}</span>
                  <strong>{count}</strong>
                </div>
              ))}
            </div>
            {data.dispatch !== 'available' && (
              <Notice error>
                {data.dispatch === 'paused'
                  ? '调度队列已暂停，等待任务暂不展示排位。'
                  : '暂时无法读取调度队列，以下为数据库任务状态；排位暂不可用。'}
              </Notice>
            )}
            {Boolean(counts?.expired) && (
              <Notice error>
                {counts?.expired} 个任务的处理租约已过期，等待 Worker
                恢复，请关注是否持续积压。
              </Notice>
            )}
            {data.orderTruncated && (
              <Notice>
                排位仅核对调度队列前 1000 条，其余任务暂不展示排位。
              </Notice>
            )}
          </>
        )}
        <div className={styles.tabs} role="group" aria-label="处理任务筛选">
          {(
            [
              ['active', '处理与等待'],
              ['failed', '失败任务'],
              ['completed', '近 24 小时完成'],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              variant={view === value ? 'primary' : 'secondary'}
              aria-pressed={view === value}
              onClick={() => {
                setView(value);
                setPages([]);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        <State
          loading={!data && !error}
          error={!data ? error : ''}
          retry={refresh}
          empty={data?.items.length === 0}
          emptyTitle="当前没有此类任务"
          emptyText="新的任务和状态变化会自动更新。"
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>位置 / 状态</th>
                  <th>剧目 / 分集</th>
                  <th>当前阶段</th>
                  <th>尝试次数</th>
                  <th>任务时间</th>
                  <th>查看</th>
                </tr>
              </thead>
              <tbody>
                {data?.items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <Badge
                        status={item.leaseExpired ? 'failed' : item.status}
                        label={item.leaseExpired ? '等待恢复' : undefined}
                      />
                      {item.queuePosition !== null && (
                        <p className={styles.position}>
                          队列第 {item.queuePosition} 位
                        </p>
                      )}
                      {item.status === 'pending' &&
                        item.queuePosition === null && (
                          <small className="muted">尚待调度</small>
                        )}
                    </td>
                    <td className={styles.title}>
                      <b>{item.dramaTitle}</b>
                      <p>
                        {item.episodeNo === null
                          ? '分集归属待核查'
                          : `第 ${item.episodeNo} 集`}{' '}
                        · {item.episodeTitle}
                      </p>
                      {item.episodeDeleted && (
                        <small className="muted">分集已归档</small>
                      )}
                    </td>
                    <td>
                      <span>{queueStage(item)}</span>
                      {item.status === 'running' && (
                        <progress
                          aria-label="处理阶段进度"
                          value={item.progress}
                          max={100}
                        />
                      )}
                      {item.errorSummary && (
                        <small className="error-text">
                          {item.errorSummary}
                        </small>
                      )}
                    </td>
                    <td>
                      {item.attempts} / {item.maxAttempts}
                    </td>
                    <td>
                      <small>创建 {dateText(item.createdAt)}</small>
                      <br />
                      <small>更新 {dateText(item.updatedAt)}</small>
                    </td>
                    <td>
                      {!item.episodeDeleted &&
                        item.dramaId &&
                        item.episodeId && (
                          <Link
                            href={
                              '/dramas/' +
                              item.dramaId +
                              '#episode-' +
                              item.episodeId
                            }
                          >
                            打开分集
                          </Link>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
        <div className={styles.footer}>
          <p className="muted">
            {data && (
              <>
                快照时间 {new Date(data.checkedAt).toLocaleTimeString('zh-CN')}{' '}
                ·{' '}
              </>
            )}
            排位不含正在处理的任务，可能随领取或重试变化；阶段进度不代表精确转码百分比。
          </p>
          <div className={styles.tabs}>
            <Button
              variant="ghost"
              disabled={pages.length === 0}
              onClick={() => setPages([])}
            >
              回到首页
            </Button>
            <Button
              variant="secondary"
              disabled={!data?.nextCursor}
              onClick={() => {
                const next = data?.nextCursor;
                if (next)
                  setPages((previous) => [
                    ...(data.cursorReset ? [] : previous),
                    next,
                  ]);
              }}
            >
              下一页
            </Button>
          </div>
        </div>
        {data?.cursorReset && (
          <p className="muted">
            上一页锚点任务已离开此列表，已展示当前第一页。
          </p>
        )}
      </section>
    </>
  );
}
