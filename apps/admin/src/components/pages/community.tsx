'use client';
import { useState } from 'react';
import type {
  CreatorApplication,
  DiscussionReport,
  SupportMessage,
  SupportTicket,
} from '@shortvideo/contracts';
import { api, dateText, errorText, useResource } from '../../lib/client';
import { Button, Field, Notice, PageHeader, State } from '../ui';

type Page<T> = { items: T[]; nextCursor: string | null };
function PageButtons({
  next,
  advance,
  reset,
}: {
  next: string | null;
  advance: (cursor: string) => void;
  reset: () => void;
}) {
  return (
    <div className="toolbar">
      <Button variant="ghost" onClick={reset}>
        返回首页
      </Button>
      <Button
        variant="secondary"
        disabled={!next}
        onClick={() => next && advance(next)}
      >
        下一页
      </Button>
    </div>
  );
}

function useQueue<T>(resource: string) {
  const [cursor, setCursor] = useState('');
  const result = useResource<Page<T>>(
    '/community/' + resource + (cursor ? '?cursor=' + cursor : ''),
  );
  return {
    ...result,
    setCursor,
    reset: () => {
      setCursor('');
      result.reload();
    },
  };
}

function useMutation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return {
    busy,
    error,
    async run(work: () => Promise<void>) {
      if (busy) return;
      setBusy(true);
      setError('');
      try {
        await work();
      } catch (error) {
        setError(errorText(error));
      } finally {
        setBusy(false);
      }
    },
  };
}

export function CreatorApplications() {
  const queue = useQueue<CreatorApplication>('applications');
  const mutation = useMutation();
  const [reviewing, setReviewing] = useState('');
  const [note, setNote] = useState('');
  const decide = (id: string, approve: boolean) =>
    mutation.run(async () => {
      await api('/community/applications/' + id, {
        method: 'PUT',
        body: approve ? { approve } : { approve, note },
      });
      setReviewing('');
      setNote('');
      queue.reset();
    });
  return (
    <>
      <PageHeader
        title="创作者入驻"
        subtitle="核对申请资料。批准后，申请人的账号即可进入创作者中心。"
      />
      {mutation.error && <Notice error>{mutation.error}</Notice>}
      <div className="panel">
        <State
          loading={queue.loading}
          error={queue.error}
          empty={!queue.data?.items.length}
          emptyText="新的入驻申请会出现在这里。"
          retry={queue.reload}
        >
          {queue.data?.items.map((item) => (
            <article className="community-admin-entry" key={item.id}>
              <h3>{item.displayName}</h3>
              <p>
                {item.contact} · {dateText(item.createdAt)}
              </p>
              {item.introduction && <p>{item.introduction}</p>}
              <div className="toolbar">
                <Button
                  disabled={mutation.busy}
                  onClick={() => void decide(item.id, true)}
                >
                  批准入驻
                </Button>
                <Button
                  variant="secondary"
                  disabled={mutation.busy}
                  onClick={() => {
                    setReviewing(item.id);
                    setNote('');
                  }}
                >
                  驳回
                </Button>
              </div>
              {reviewing === item.id && (
                <form
                  className="community-admin-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void decide(item.id, false);
                  }}
                >
                  <Field label="驳回原因">
                    <textarea
                      required
                      maxLength={500}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  </Field>
                  <Button
                    variant="danger"
                    type="submit"
                    disabled={mutation.busy || !note.trim()}
                  >
                    确认驳回
                  </Button>
                </form>
              )}
            </article>
          ))}
        </State>
        <PageButtons
          next={queue.data?.nextCursor ?? null}
          advance={queue.setCursor}
          reset={queue.reset}
        />
      </div>
    </>
  );
}

const ticketLabels = { open: '待回复', answered: '已回复', closed: '已关闭' };
export function SupportDesk() {
  const queue = useQueue<SupportTicket>('support');
  const mutation = useMutation();
  const [id, setId] = useState('');
  const [cursor, setCursor] = useState('');
  const [reply, setReply] = useState('');
  const [clientId, setClientId] = useState('');
  const selected = useResource<
    Page<SupportMessage> & { status: SupportTicket['status'] }
  >(
    id
      ? '/community/support/' + id + (cursor ? '?cursor=' + cursor : '')
      : null,
  );
  async function send() {
    const key = clientId || crypto.randomUUID();
    setClientId(key);
    await api('/community/support/' + id, {
      method: 'POST',
      body: { clientId: key, body: reply },
    });
    setReply('');
    setClientId('');
    setCursor('');
    selected.reload();
    queue.reload();
  }
  return (
    <>
      <PageHeader
        title="客服工单"
        subtitle="查看用户反馈与历史对话，回复后用户可在 App 中查看。"
      />
      {mutation.error && <Notice error>{mutation.error}</Notice>}
      <div className="panel">
        <State
          loading={queue.loading}
          error={queue.error}
          empty={!queue.data?.items.length}
          emptyText="用户提交的反馈会出现在这里。"
          retry={queue.reload}
        >
          {queue.data?.items.map((ticket) => (
            <article className="community-admin-entry" key={ticket.id}>
              <h3>
                {ticketLabels[ticket.status]} · {dateText(ticket.updatedAt)}
              </h3>
              <p>{ticket.preview}</p>
              <Button
                variant="secondary"
                disabled={mutation.busy}
                onClick={() => {
                  setId(ticket.id);
                  setCursor('');
                  setReply('');
                  setClientId('');
                }}
              >
                查看工单
              </Button>
            </article>
          ))}
        </State>
        <PageButtons
          next={queue.data?.nextCursor ?? null}
          advance={queue.setCursor}
          reset={queue.reset}
        />
      </div>
      {id && (
        <div className="panel community-admin-entry">
          <h2>工单对话</h2>
          <State
            loading={selected.loading}
            error={selected.error}
            retry={selected.reload}
          >
            {selected.data?.items.map((item) => (
              <article key={item.id}>
                <strong>
                  {item.role === 'user' ? '用户' : '客服'} ·{' '}
                  {dateText(item.createdAt)}
                </strong>
                <p>{item.body}</p>
              </article>
            ))}
            {selected.data?.nextCursor && (
              <PageButtons
                next={selected.data.nextCursor}
                advance={setCursor}
                reset={() => setCursor('')}
              />
            )}
            {selected.data && selected.data.status !== 'closed' && (
              <form
                className="community-admin-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void mutation.run(send);
                }}
              >
                <Field label="客服回复">
                  <textarea
                    required
                    maxLength={1000}
                    value={reply}
                    onChange={(e) => {
                      setReply(e.target.value);
                      setClientId('');
                    }}
                  />
                </Field>
                <div className="toolbar">
                  <Button
                    type="submit"
                    disabled={mutation.busy || !reply.trim()}
                  >
                    发送回复
                  </Button>
                  <Button
                    variant="secondary"
                    type="button"
                    disabled={mutation.busy}
                    onClick={() =>
                      void mutation.run(async () => {
                        await api('/community/support/' + id + '/close', {
                          method: 'PUT',
                        });
                        selected.reload();
                        queue.reload();
                      })
                    }
                  >
                    关闭工单
                  </Button>
                </div>
              </form>
            )}
          </State>
        </div>
      )}
    </>
  );
}

export function DiscussionReports() {
  const [tab, setTab] = useState(0);
  return (
    <>
      <PageHeader
        title="社区内容管理"
        subtitle="审核创作者动态、动态评论和用户举报。操作将写入审计记录。"
      />
      <div className="toolbar">
        {['内容举报', '创作者动态', '动态评论'].map((title, i) => (
          <Button
            key={title}
            variant={tab === i ? 'primary' : 'secondary'}
            onClick={() => setTab(i)}
          >
            {title}
          </Button>
        ))}
      </div>
      {tab === 0 ? (
        <ReportQueue />
      ) : (
        <PublicationReview key={tab} comments={tab === 2} />
      )}
    </>
  );
}
function ReportQueue() {
  const queue = useQueue<DiscussionReport>('reports');
  const mutation = useMutation();
  const decide = (id: string, hide: boolean) =>
    mutation.run(async () => {
      await api('/community/reports/' + id, { method: 'PUT', body: { hide } });
      queue.reset();
    });
  return (
    <>
      {mutation.error && <Notice error>{mutation.error}</Notice>}
      <div className="panel">
        <State
          loading={queue.loading}
          error={queue.error}
          empty={!queue.data?.items.length}
          emptyText="这里会显示待处理举报。"
          retry={queue.reload}
        >
          {queue.data?.items.map((report) => (
            <article className="community-admin-entry" key={report.id}>
              <h3>举报 · {dateText(report.createdAt)}</h3>
              <blockquote>{report.body}</blockquote>
              <p>{report.reason}</p>
              <div className="toolbar">
                <Button
                  variant="danger"
                  disabled={mutation.busy}
                  onClick={() => void decide(report.id, true)}
                >
                  隐藏内容
                </Button>
                <Button
                  variant="secondary"
                  disabled={mutation.busy}
                  onClick={() => void decide(report.id, false)}
                >
                  驳回举报
                </Button>
              </div>
            </article>
          ))}
        </State>
        <PageButtons
          next={queue.data?.nextCursor ?? null}
          advance={queue.setCursor}
          reset={queue.reset}
        />
      </div>
    </>
  );
}

function PublicationReview({ comments }: { comments: boolean }) {
  const resource = comments ? 'publication-comments' : 'publications';
  const queue =
    useQueue<import('@shortvideo/contracts').PublicationRow>(resource);
  const action = useMutation();
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>{comments ? '动态评论' : '创作者动态'}</h2>
      </div>
      {action.error && <Notice error>{action.error}</Notice>}
      <State
        loading={queue.loading}
        error={queue.error}
        empty={!queue.data?.items.length}
        emptyText="暂无内容"
        retry={queue.reload}
      >
        {queue.data?.items.map((post) => (
          <article key={post.id} className="community-admin-entry">
            <h3>
              {post.name || '用户'} · {post.title}{' '}
              {post.episodeNo ? '第 ' + post.episodeNo + ' 集' : ''}
            </h3>
            <p className="muted">
              {dateText(post.createdAt)} · {post.hidden ? '已隐藏' : '可见'}
            </p>
            <blockquote
              style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
            >
              {post.body}
            </blockquote>
            <Button
              disabled={action.busy}
              variant={post.hidden ? 'secondary' : 'danger'}
              onClick={() =>
                void action.run(async () => {
                  await api('/community/' + resource + '/' + post.id, {
                    method: 'PUT',
                    body: { revision: post.revision, hidden: !post.hidden },
                  });
                  queue.reload();
                })
              }
            >
              {post.hidden ? '恢复展示' : '隐藏' + (comments ? '评论' : '动态')}
            </Button>
          </article>
        ))}
      </State>
      <PageButtons
        next={queue.data?.nextCursor ?? null}
        advance={queue.setCursor}
        reset={queue.reset}
      />
    </section>
  );
}
