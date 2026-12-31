'use client';

import { reward } from '../../lib/reward';
import { useState } from 'react';
import type {
  CastMember,
  CpAdminEntry,
  CpEntryFilter,
  CpHistoryItem,
  CpResult,
  Permission,
} from '@shortvideo/contracts';
import { api, errorText, useResource } from '../../lib/client';
import { BannerForm } from '../operations-editor';
import { Button, Field, Modal, Notice, PageHeader, State } from '../ui';

interface Listing {
  month: string;
  currentMonth: string;
  items: CpAdminEntry[];
  nextCursor: string | null;
  result: CpResult | null;
}
const path = '/cp-rankings';
const number = (value: number) => value.toLocaleString('zh-CN');

export function CpRankings({ permissions }: { permissions: Permission[] }) {
  const [bannerTarget, setBannerTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [month, setMonth] = useState('');
  const [filter, setFilter] = useState<CpEntryFilter>('published');
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [settling, setSettling] = useState(false);
  const [settleBusy, setSettleBusy] = useState(false);
  const [edit, setEdit] = useState<{
    entry: CpAdminEntry;
    mode: 'entry' | 'score' | 'history';
  } | null>(null);
  const query = new URLSearchParams({ q: search, filter });
  if (month) query.set('month', month);
  if (cursor) query.set('cursor', cursor);
  const list = useResource<Listing>(path + '?' + query.toString());
  const info = list.data;
  const close = () => setEdit(null);
  const saved = (text: string) => {
    close();
    setNotice(text);
    list.reload();
  };
  async function settle() {
    if (!info || settleBusy) return;
    setError('');
    setSettleBusy(true);
    try {
      await api(path + '/' + info.month + '/settle', { method: 'POST' });
      saved(info.month + ' 榜期已核定。');
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSettling(false);
      setSettleBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        title="CP 榜管理"
        subtitle={'配置参榜剧集、调整有效' + reward.name + '和核定月奖'}
      />
      <section className="panel">
        <form
          className="filters cp-filters"
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(term);
            setCursor('');
          }}
        >
          <Field label="榜期">
            <input
              type="month"
              min="2000-01"
              max={info?.currentMonth}
              value={month || info?.month || ''}
              onChange={(event) => {
                setMonth(event.target.value);
                setCursor('');
                setNotice('');
                setError('');
              }}
            />
          </Field>
          <Field label="参榜状态">
            <select
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value as CpEntryFilter);
                setError('');
                setCursor('');
                setNotice('');
              }}
            >
              <option value="published">全部已发布</option>
              <option value="enabled">参榜中</option>
              <option value="disabled">未参榜</option>
              <option value="history">本期有记录（含已下架）</option>
            </select>
          </Field>
          <Field label="剧目或 CP 名">
            <input
              value={term}
              maxLength={100}
              onChange={(event) => setTerm(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="secondary">
            搜索
          </Button>
        </form>
        {notice && <Notice>{notice}</Notice>}
        {error && <Notice error>{error}</Notice>}
        <State loading={list.loading} error={list.error} retry={list.reload}>
          {info && (
            <>
              <p>
                {info.result
                  ? '本期已核定'
                  : info.month === info.currentMonth
                    ? '用户打榜进行中'
                    : '用户打榜已截止，可调整并核定月奖'}
              </p>
              {info.month < info.currentMonth && !info.result && (
                <Button type="button" onClick={() => setSettling(true)}>
                  核定本期前五名
                </Button>
              )}
              {info.result && (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>名次</th>
                        <th>剧目</th>
                        <th>有效{reward.name}</th>
                        <th>现金</th>
                        <th>ARIVO 算力费</th>
                        <th>Banner</th>
                      </tr>
                    </thead>
                    <tbody>
                      {info.result.winners.map((winner) => (
                        <tr key={winner.dramaId}>
                          <td>{winner.rank}</td>
                          <td>{winner.dramaTitle}</td>
                          <td>{number(winner.score)}</td>
                          <td>{number(winner.cashMinor / 100)} 元</td>
                          <td>{number(winner.arivoMinor / 100)} 元</td>
                          <td>
                            {winner.banner ? (
                              permissions.includes('banner:write') ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  onClick={() =>
                                    setBannerTarget({
                                      id: winner.dramaId,
                                      title: winner.dramaTitle,
                                    })
                                  }
                                >
                                  安排 Banner
                                </Button>
                              ) : (
                                '上 Banner'
                              )
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!info.result.winners.length && <p>本期无获奖剧目。</p>}
                </div>
              )}
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>剧目 / CP</th>
                      <th>参榜</th>
                      <th>用户投入</th>
                      <th>运营调整</th>
                      <th>有效{reward.name}</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {info.items.map((entry) => (
                      <tr key={entry.id}>
                        <td>
                          <strong>{entry.title}</strong>
                          <div>{entry.name || '未配置 CP'}</div>
                        </td>
                        <td>
                          {entry.published
                            ? entry.enabled
                              ? '参榜中'
                              : '未参榜'
                            : '未发布'}
                        </td>
                        <td>{number(entry.userCircles)}</td>
                        <td>{number(entry.score - entry.userCircles)}</td>
                        <td>{number(entry.score)}</td>
                        <td>
                          {entry.published && (
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => setEdit({ entry, mode: 'entry' })}
                            >
                              编辑 CP
                            </Button>
                          )}
                          {!info.result && entry.published && entry.enabled && (
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => setEdit({ entry, mode: 'score' })}
                            >
                              调整{reward.scoreUnit}数
                            </Button>
                          )}
                          {entry.scoreVersion !== '0' && (
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() =>
                                setEdit({ entry, mode: 'history' })
                              }
                            >
                              流水
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!info.items.length && <p>没有匹配的剧目。</p>}
              {cursor && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setCursor('')}
                >
                  返回首页
                </Button>
              )}
              {info.nextCursor && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setCursor(info.nextCursor ?? '')}
                >
                  下一页
                </Button>
              )}
            </>
          )}
        </State>
      </section>
      {bannerTarget && (
        <BannerForm
          banner={null}
          initialTarget={bannerTarget}
          dramas={[]}
          onClose={() => setBannerTarget(null)}
          onSaved={() => {
            setBannerTarget(null);
            setNotice('首页轮播已保存。');
          }}
        />
      )}
      {info && edit?.mode === 'entry' && (
        <EntryEditor entry={edit.entry} close={close} saved={saved} />
      )}
      {info && edit?.mode === 'score' && (
        <ScoreEditor
          month={info.month}
          entry={edit.entry}
          close={close}
          saved={saved}
        />
      )}
      {info && edit?.mode === 'history' && (
        <History month={info.month} entry={edit.entry} close={close} />
      )}
      {info && settling && (
        <Modal
          title={'核定 ' + info.month + ' 月榜'}
          onClose={() => {
            if (!settleBusy) setSettling(false);
          }}
        >
          <p>
            按当前有效{reward.name}数保存最终前五名与奖励。本期核定完成后锁定
            {reward.scoreUnit}数。
          </p>
          <Button
            type="button"
            disabled={settleBusy}
            onClick={() => void settle()}
          >
            确认核定
          </Button>
        </Modal>
      )}
    </>
  );
}

function EntryEditor({
  entry,
  close,
  saved,
}: {
  entry: CpAdminEntry;
  close: () => void;
  saved: (text: string) => void;
}) {
  const [name, setName] = useState(entry.name ?? '');
  const [enabled, setEnabled] = useState(entry.enabled);
  const [first, setFirst] = useState(entry.firstCastId ?? '');
  const [second, setSecond] = useState(entry.secondCastId ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const entryPath = path + '/entries/' + entry.id;
  const cast = useResource<CastMember[]>(entryPath + '/cast');
  async function save() {
    setError('');
    setBusy(true);
    try {
      await api(entryPath, {
        method: 'PATCH',
        body: {
          name: name.trim() || null,
          enabled,
          firstCastId: first || null,
          secondCastId: second || null,
          rowVersion: entry.rowVersion,
        },
      });
      saved('CP 配置已保存。');
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={'编辑 CP · ' + entry.title}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label="CP 名称">
          <input
            maxLength={80}
            value={name}
            required={enabled}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <State loading={cast.loading} error={cast.error} retry={cast.reload}>
          <Field label="左侧角色">
            <select
              value={first}
              onChange={(event) => setFirst(event.target.value)}
            >
              <option value="">未绑定</option>
              {cast.data?.map((member) => (
                <option value={member.id} key={member.id}>
                  {member.characterName}
                </option>
              ))}
            </select>
          </Field>
          <Field label="右侧角色">
            <select
              value={second}
              onChange={(event) => setSecond(event.target.value)}
            >
              <option value="">未绑定</option>
              {cast.data?.map((member) => (
                <option value={member.id} key={member.id}>
                  {member.characterName}
                </option>
              ))}
            </select>
          </Field>
        </State>
        <label>
          <input
            type="checkbox"
            checked={enabled}
            disabled={!entry.published && !enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />{' '}
          参加 CP 榜
        </label>
        {error && <Notice error>{error}</Notice>}
        <Button type="submit" disabled={busy || cast.loading || !!cast.error}>
          保存配置
        </Button>
      </form>
    </Modal>
  );
}

function ScoreEditor({
  month,
  entry,
  close,
  saved,
}: {
  month: string;
  entry: CpAdminEntry;
  close: () => void;
  saved: (text: string) => void;
}) {
  const [score, setScore] = useState(String(entry.score));
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{
    score: number;
    rank: number | null;
  } | null>(null);
  const base = path + '/' + month + '/entries/' + entry.id;
  const total = Number(score);
  const ready = preview?.score === total;
  async function submit() {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      if (!ready) {
        const value = await api<{ rank: number | null }>(
          base + '/preview?score=' + total,
        );
        setPreview({ score: total, rank: value.rank });
        return;
      }
      await api(base + '/score', {
        method: 'PATCH',
        body: {
          score: total,
          reason: reason.trim(),
          rowVersion: entry.scoreVersion,
        },
      });
      saved('有效' + reward.name + '已调整。');
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={'调整有效' + reward.name + ' · ' + entry.title}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p>
          {month} 榜期 · 当前 {number(entry.score)} {reward.scoreUnit}
        </p>
        <Field label="调整后的总数">
          <input
            type="number"
            min={0}
            max={9_000_000_000_000_000}
            step={1}
            value={score}
            required
            onChange={(event) => {
              setScore(event.target.value);
              setPreview(null);
            }}
          />
        </Field>
        <Field label="调整原因">
          <textarea
            maxLength={500}
            rows={3}
            required
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        {ready && (
          <p>
            差额 {total >= entry.score ? '+' : ''}
            {number(total - entry.score)} {reward.scoreUnit} ·{' '}
            {preview.rank ? '预计第 ' + preview.rank + ' 名' : '剧目暂未参榜'}
            。本次调整计入月奖。
          </p>
        )}
        {error && <Notice error>{error}</Notice>}
        <Button type="submit" disabled={busy}>
          {ready ? '确认调整' : '预览名次'}
        </Button>
      </form>
    </Modal>
  );
}

function History({
  month,
  entry,
  close,
}: {
  month: string;
  entry: CpAdminEntry;
  close: () => void;
}) {
  const history = useResource<CpHistoryItem[]>(
    path + '/' + month + '/entries/' + entry.id + '/history',
  );
  return (
    <Modal title={'打榜流水 · ' + entry.title} onClose={close} wide>
      <State
        loading={history.loading}
        error={history.error}
        retry={history.reload}
      >
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>来源</th>
                <th>差额</th>
                <th>总数</th>
                <th>原因</th>
              </tr>
            </thead>
            <tbody>
              {history.data?.map((item) => (
                <tr key={item.id}>
                  <td>
                    {new Date(item.createdAt).toLocaleString('zh-CN', {
                      timeZone: 'Asia/Shanghai',
                    })}
                  </td>
                  <td>
                    {item.kind === 'vote'
                      ? '用户打榜'
                      : item.operatorId
                        ? '运营调整 · ' + item.operatorId
                        : '系统管理员调整'}
                  </td>
                  <td>
                    {item.delta > 0 ? '+' : ''}
                    {number(item.delta)}
                  </td>
                  <td>{number(item.score)}</td>
                  <td>{item.reason ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </State>
    </Modal>
  );
}
