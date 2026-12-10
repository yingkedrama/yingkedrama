'use client';
import { useState } from 'react';
import type {
  Session,
  Banner,
  Recommendation,
  Drama,
  Asset,
  Operator,
  Analytics as AnalyticsData,
  DailyPlaybackPerformance,
  Page,
  Permission,
} from '@shortvideo/contracts';
import { permissions, permissionLabels } from '@shortvideo/contracts';
import { api, useResource, errorText, dateText } from '../../lib/client';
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
import { can } from '../admin-app';

export function Operations({ session }: { session: Session }) {
  const banners = useResource<Banner[]>(
      can(session, 'banner:write') ? '/banners' : null,
    ),
    slots = useResource<Recommendation[]>(
      can(session, 'recommendation:write') ? '/recommendations' : null,
    ),
    dramas = useResource<Page<Drama>>('/dramas?limit=100');
  const [edit, setEdit] = useState<Banner | 'new' | null>(null),
    [slot, setSlot] = useState<Recommendation | null>(null);
  const preview = banners.data?.find((b) => b.status === 'enabled');
  return (
    <>
      <PageHeader
        title="运营资源"
        subtitle="安排首页的每一次相遇，把好故事放在显眼处。"
      >
        {can(session, 'banner:write') && (
          <Button icon="plus" onClick={() => setEdit('new')}>
            新建轮播
          </Button>
        )}
      </PageHeader>
      <div className="operations-layout">
        <div>
          {can(session, 'banner:write') && (
            <section className="panel">
              <div className="panel-heading">
                <h2>首页轮播</h2>
                <span className="muted">按顺序升序展示 · 同序按创建时间</span>
              </div>
              <State
                loading={banners.loading}
                error={banners.error}
                empty={banners.data?.length === 0}
                emptyTitle="还没有首页轮播"
                emptyText="新建轮播，选择图片、目标剧目与展示排期。"
                retry={banners.reload}
              >
                {banners.data?.map((b) => (
                  <article className="banner-row" key={b.id}>
                    <span className="order-number">{b.sortOrder}</span>
                    <Cover url={b.imageUrl} title={b.title} />
                    <div className="banner-info">
                      <h3>{b.title}</h3>
                      <p>跳转至《{b.dramaTitle}》</p>
                      <small>
                        {dateText(b.startsAt)} 至 {dateText(b.endsAt)}
                        <br />
                        {!b.startsAt && !b.endsAt ? '长期展示' : '按排期生效'}
                      </small>
                    </div>
                    <div>
                      <Badge status={b.status} />
                      <Button variant="ghost" onClick={() => setEdit(b)}>
                        编辑
                      </Button>
                    </div>
                  </article>
                ))}
              </State>
            </section>
          )}
          {can(session, 'recommendation:write') && (
            <section className="panel">
              <div className="panel-heading">
                <h2>精选推荐位</h2>
                <span className="muted">最多 24 部剧目</span>
              </div>
              <State
                loading={slots.loading}
                error={slots.error}
                retry={slots.reload}
              >
                {slots.data?.map((s) => (
                  <div className="slot-row" key={s.id}>
                    <span>
                      <b>{s.title}</b>
                      <small>{s.dramaIds.length} 部精选内容</small>
                    </span>
                    <Badge status={s.enabled ? 'enabled' : 'disabled'} />
                    <Button variant="secondary" onClick={() => setSlot(s)}>
                      编辑推荐
                    </Button>
                  </div>
                ))}
              </State>
            </section>
          )}
        </div>
        <aside className="panel app-preview">
          <span className="eyebrow">APP 首页预览</span>
          <div className="phone-preview">
            <h2>
              呼拉圈 <Icon name="search" />
            </h2>
            <p>推荐　 新剧　 都市　 甜宠</p>
            {preview ? (
              <div className="phone-hero">
                <Cover url={preview.imageUrl} title={preview.title} />
                <div>
                  <span>编辑精选</span>
                  <h3>{preview.title}</h3>
                  <b>立即观看 →</b>
                </div>
              </div>
            ) : (
              <div className="phone-empty">启用轮播后显示预览</div>
            )}
            <h3>为你精选</h3>
            <div className="phone-posters">
              {dramas.data?.items
                .filter((d) => d.status === 'published')
                .slice(0, 3)
                .map((d) => (
                  <div key={d.id}>
                    <Cover url={d.coverUrl} title={d.title} />
                    <small>{d.title}</small>
                  </div>
                ))}
            </div>
          </div>
          <small>
            此处仅预览已启用的首条轮播。实际上线仍按排期与内容状态判断。
          </small>
        </aside>
      </div>
      {edit && (
        <BannerForm
          banner={edit === 'new' ? null : edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            banners.reload();
          }}
        />
      )}
      {slot && (
        <RecommendationForm
          slot={slot}
          dramas={dramas.data?.items ?? []}
          onClose={() => setSlot(null)}
          onSaved={() => {
            setSlot(null);
            slots.reload();
          }}
        />
      )}
    </>
  );
}
const localDate = (s: string | null) =>
  s
    ? new Date(new Date(s).getTime() - new Date(s).getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16)
    : '';
function BannerForm({
  banner,
  onClose,
  onSaved,
}: {
  banner: Banner | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const assets = useResource<Asset[]>('/assets'),
    dramas = useResource<Page<Drama>>('/dramas?limit=100');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <Modal title={banner ? '编辑首页轮播' : '新建首页轮播'} onClose={onClose}>
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          const f = new FormData(e.currentTarget);
          try {
            await api('/banners' + (banner ? '/' + banner.id : ''), {
              method: banner ? 'PATCH' : 'POST',
              body: {
                title: f.get('title'),
                imageAssetId: f.get('imageAssetId'),
                targetDramaId: f.get('targetDramaId'),
                placement: 'home',
                sortOrder: Number(f.get('sortOrder')),
                startsAt: f.get('startsAt')
                  ? new Date(String(f.get('startsAt'))).toISOString()
                  : null,
                endsAt: f.get('endsAt')
                  ? new Date(String(f.get('endsAt'))).toISOString()
                  : null,
                status: f.get('status'),
                ...(banner ? { rowVersion: banner.rowVersion } : {}),
              },
            });
            onSaved();
          } catch (e) {
            setError(errorText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Notice error>{error}</Notice>}
        <Field label="轮播标题">
          <input
            name="title"
            required
            maxLength={150}
            defaultValue={banner?.title}
          />
        </Field>
        <Field
          label="轮播图片"
          hint="关联剧目已裁剪 6:5 首页精选图时，首页优先展示精选图；此处图片作为备用。"
        >
          <select
            name="imageAssetId"
            required
            defaultValue={banner?.imageAssetId ?? ''}
          >
            <option value="">选择已上传的图片</option>
            {assets.data
              ?.filter((a) => a.status === 'ready')
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {a.width}×{a.height}
                </option>
              ))}
          </select>
        </Field>
        <Field label="目标剧目" hint="轮播启用时，目标剧目必须已发布。">
          <select
            name="targetDramaId"
            required
            defaultValue={banner?.targetDramaId ?? ''}
          >
            <option value="">选择跳转剧目</option>
            {dramas.data?.items.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title} · {d.status === 'published' ? '已发布' : '未发布'}
              </option>
            ))}
          </select>
        </Field>
        <div className="form-row">
          <Field label="展示顺序">
            <input
              name="sortOrder"
              type="number"
              min={0}
              max={999}
              defaultValue={banner?.sortOrder ?? 0}
              required
            />
          </Field>
          <Field label="状态">
            <select name="status" defaultValue={banner?.status ?? 'draft'}>
              <option value="draft">草稿</option>
              <option value="enabled">启用</option>
              <option value="disabled">停用</option>
            </select>
          </Field>
        </div>
        <div className="form-row">
          <Field label="开始时间（本地时间）">
            <input
              name="startsAt"
              type="datetime-local"
              defaultValue={localDate(banner?.startsAt ?? null)}
            />
          </Field>
          <Field label="结束时间（本地时间）">
            <input
              name="endsAt"
              type="datetime-local"
              defaultValue={localDate(banner?.endsAt ?? null)}
            />
          </Field>
        </div>
        {(assets.error || dramas.error) && (
          <Notice error>{assets.error || dramas.error}</Notice>
        )}
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={busy}>
            保存轮播
          </Button>
        </div>
      </form>
    </Modal>
  );
}
function RecommendationForm({
  slot,
  dramas,
  onClose,
  onSaved,
}: {
  slot: Recommendation;
  dramas: Drama[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [ids, setIds] = useState(slot.dramaIds),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <Modal title="编辑精选推荐" onClose={onClose}>
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          const f = new FormData(e.currentTarget);
          try {
            await api('/recommendations/' + slot.id, {
              method: 'PATCH',
              body: {
                title: f.get('title'),
                enabled: f.get('enabled') === 'on',
                dramaIds: ids,
                rowVersion: slot.rowVersion,
              },
            });
            onSaved();
          } catch (e) {
            setError(errorText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Notice error>{error}</Notice>}
        <Field label="推荐位名称">
          <input
            name="title"
            defaultValue={slot.title}
            required
            maxLength={150}
          />
        </Field>
        <label className="checkbox-row">
          <input type="checkbox" name="enabled" defaultChecked={slot.enabled} />
          启用推荐位
        </label>
        <p className="muted">按勾选先后排序，取消勾选后重选可调整位置。</p>
        <div className="selection-list">
          {dramas
            .filter((d) => d.status === 'published')
            .map((d) => (
              <label className="checkbox-row" key={d.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(d.id)}
                  disabled={!ids.includes(d.id) && ids.length >= 24}
                  onChange={(e) =>
                    setIds((old) =>
                      e.target.checked
                        ? [...old, d.id]
                        : old.filter((id) => id !== d.id),
                    )
                  }
                />
                <span>
                  {ids.includes(d.id) ? `${ids.indexOf(d.id) + 1}. ` : ''}
                  {d.title}
                </span>
              </label>
            ))}
        </div>
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={busy}>
            保存推荐
          </Button>
        </div>
      </form>
    </Modal>
  );
}
export function Accounts() {
  const list = useResource<Operator[]>('/operators');
  const [edit, setEdit] = useState<Operator | 'new' | null>(null);
  return (
    <>
      <PageHeader
        title="账号与权限"
        subtitle="按职责分配权限，让内容协作有序、安全。"
      >
        <Button icon="plus" onClick={() => setEdit('new')}>
          添加运营账号
        </Button>
      </PageHeader>
      <Notice>
        系统管理员由服务端环境变量配置。修改运营账号权限、密码或状态后，原会话立即失效。
      </Notice>
      <section className="panel">
        <div className="panel-heading">
          <h2>运营账号</h2>
          <span className="muted">仅系统管理员可管理</span>
        </div>
        <State
          loading={list.loading}
          error={list.error}
          empty={list.data?.length === 0}
          emptyTitle="还没有运营账号"
          emptyText="添加运营账号，并按职责分配操作权限。"
          retry={list.reload}
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>账号</th>
                  <th>角色</th>
                  <th>操作权限</th>
                  <th>状态</th>
                  <th>更新时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.data?.map((o) => (
                  <tr key={o.id}>
                    <td>
                      <div className="account-cell">
                        <span className="avatar">
                          {o.username.slice(0, 1).toUpperCase()}
                        </span>
                        <b>{o.username}</b>
                      </div>
                    </td>
                    <td>运营人员</td>
                    <td>
                      <div className="permission-tags">
                        {o.permissions.map((p) => (
                          <span key={p}>{permissionLabels[p]}</span>
                        ))}
                        {!o.permissions.length && <span>无操作权限</span>}
                      </div>
                    </td>
                    <td>
                      <Badge status={o.status} />
                    </td>
                    <td>{dateText(o.updatedAt)}</td>
                    <td>
                      <Button variant="ghost" onClick={() => setEdit(o)}>
                        编辑权限
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
      </section>
      {edit && (
        <AccountForm
          operator={edit === 'new' ? null : edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            list.reload();
          }}
        />
      )}
    </>
  );
}
function AccountForm({
  operator,
  onClose,
  onSaved,
}: {
  operator: Operator | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [grants, setGrants] = useState<Permission[]>(
      operator?.permissions ?? [],
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <Modal title={operator ? '编辑运营账号' : '添加运营账号'} onClose={onClose}>
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          const f = new FormData(e.currentTarget);
          const password = String(f.get('password') ?? '');
          try {
            await api('/operators' + (operator ? '/' + operator.id : ''), {
              method: operator ? 'PATCH' : 'POST',
              body: operator
                ? {
                    rowVersion: operator.rowVersion,
                    status: f.get('status'),
                    permissions: grants,
                    ...(password ? { password } : {}),
                  }
                : {
                    username: f.get('username'),
                    password,
                    permissions: grants,
                  },
            });
            onSaved();
          } catch (e) {
            setError(errorText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Notice error>{error}</Notice>}
        <Field label="账号" hint="3—64 位英文字母、数字、下划线、点或短横线">
          <input
            name="username"
            required
            disabled={!!operator}
            defaultValue={operator?.username}
            pattern="[A-Za-z0-9][A-Za-z0-9_.-]{2,63}"
            autoComplete="off"
          />
        </Field>
        <Field
          label={operator ? '重置密码（留空保持现有密码）' : '初始密码'}
          hint="至少 12 位，建议使用随机密码。"
        >
          <input
            name="password"
            type="password"
            required={!operator}
            minLength={12}
            maxLength={128}
            autoComplete="new-password"
          />
        </Field>
        {operator && (
          <Field label="账号状态">
            <select name="status" defaultValue={operator.status}>
              <option value="active">正常</option>
              <option value="disabled">禁用</option>
            </select>
          </Field>
        )}
        <fieldset>
          <legend>操作权限</legend>
          {permissions.map((p) => (
            <label className="checkbox-row" key={p}>
              <input
                type="checkbox"
                checked={grants.includes(p)}
                onChange={(e) =>
                  setGrants((v) =>
                    e.target.checked ? [...v, p] : v.filter((x) => x !== p),
                  )
                }
              />
              {permissionLabels[p]}
            </label>
          ))}
        </fieldset>
        <Notice>上传与发布为独立权限。运营账号无法管理其他账号。</Notice>
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={busy}>
            保存账号
          </Button>
        </div>
      </form>
    </Modal>
  );
}
export function Analytics() {
  const [days, setDays] = useState(7);
  const report = useResource<AnalyticsData>('/analytics?days=' + days);
  const data = report.data;
  const maximum = Math.max(1, ...(data?.trend.map((d) => d.plays) ?? []));
  const download = () => {
    if (!data) return;
    const csv =
      '\uFEFF日期,播放开始次数\n' +
      data.trend.map((t) => `${t.date},${t.plays}`).join('\n');
    const url = URL.createObjectURL(
      new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `呼拉圈播放趋势-${days}天.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <PageHeader
        title="数据分析"
        subtitle="从每一次播放里，了解观众喜欢的故事。"
      >
        <select
          aria-label="分析时间范围"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
        >
          <option value={7}>最近 7 天</option>
          <option value={14}>最近 14 天</option>
          <option value={30}>最近 30 天</option>
        </select>
        <Button
          variant="secondary"
          icon="download"
          disabled={!data}
          onClick={download}
        >
          导出趋势
        </Button>
      </PageHeader>
      <State
        loading={report.loading}
        error={report.error}
        retry={report.reload}
      >
        {data && (
          <>
            <div className="stats-grid three">
              {[
                { label: '播放开始次数', value: data.plays, icon: 'play' },
                {
                  label: '观看人数',
                  value: data.viewers,
                  icon: 'users-round',
                },
                {
                  label: '播放结束次数',
                  value: data.completions,
                  icon: 'clipboard-check',
                },
              ].map((s) => (
                <div className="panel stat" key={s.label}>
                  <span>
                    {s.label}
                    <Icon name={s.icon} />
                  </span>
                  <strong>{s.value.toLocaleString()}</strong>
                  <small>
                    {s.label === '观看人数'
                      ? '按账号或游客身份去重'
                      : `最近 ${days} 天 · 按 UTC 统计`}
                  </small>
                </div>
              ))}
            </div>
            <section className="panel">
              <div className="panel-heading">
                <h2>播放趋势</h2>
                <span className="chart-legend">播放开始次数</span>
              </div>
              <div
                className="bar-chart"
                role="img"
                aria-label={`最近 ${days} 天播放开始共 ${data.plays} 次`}
              >
                {data.trend.map((t) => (
                  <div className="chart-column" key={t.date}>
                    <span>{t.plays}</span>
                    <div
                      className="chart-bar"
                      style={{ height: Math.max(2, (t.plays / maximum) * 190) }}
                      title={`${t.date}：${t.plays} 次`}
                    />
                    <small>{t.date.slice(5)}</small>
                  </div>
                ))}
              </div>
              {!data.plays && (
                <p className="muted">
                  暂无播放事件。App 播放后会在这里显示实际数据。
                </p>
              )}
            </section>
          </>
        )}
      </State>
      <PlaybackPerformance />
      {data && !report.loading && !report.error && (
        <section className="panel">
          <h2>热门内容</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>排名</th>
                  <th>剧目</th>
                  <th>播放开始</th>
                  <th>观看人数</th>
                </tr>
              </thead>
              <tbody>
                {data.ranking.map((r, i) => (
                  <tr key={r.id}>
                    <td>
                      <span className={'rank ' + (i < 3 ? 'leading' : '')}>
                        {i + 1}
                      </span>
                    </td>
                    <td>
                      <b>{r.title}</b>
                    </td>
                    <td>{r.plays.toLocaleString()}</td>
                    <td>{r.viewers.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.ranking.length && (
              <div className="empty compact">暂无播放排行</div>
            )}
          </div>
        </section>
      )}
    </>
  );
}

function PlaybackPerformance() {
  const [date, setDate] = useState('');
  const report = useResource<DailyPlaybackPerformance>(
    '/analytics/playback-performance' +
      (date ? '?date=' + encodeURIComponent(date) : ''),
  );
  const day = date || report.data?.date || '';

  return (
    <section className="panel" aria-labelledby="playback-performance-heading">
      <div className="panel-heading">
        <div>
          <h2 id="playback-performance-heading">播放性能</h2>
          <p className="muted">北京时间 · 已授权起播样本 · 耗时单位 ms</p>
        </div>
        <div className="actions">
          <input
            type="date"
            aria-label="播放性能日期（北京时间）"
            value={day}
            onChange={(event) => setDate(event.currentTarget.value)}
          />
          <Button
            variant="secondary"
            onClick={() => (date ? setDate('') : report.reload())}
          >
            今天
          </Button>
        </div>
      </div>
      <State
        loading={report.loading}
        error={report.error}
        retry={report.reload}
      >
        {report.data?.rows.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>网络</th>
                  <th>播放档位</th>
                  <th>起播成功 / 失败</th>
                  <th>首帧 P50</th>
                  <th>首帧 P95</th>
                  <th>授权 P95</th>
                  <th>加载片源至首帧 P95</th>
                  <th>卡顿次数</th>
                  <th>累计卡顿</th>
                </tr>
              </thead>
              <tbody>
                {report.data.rows.map((row) => (
                  <tr key={`${row.network}/${row.quality}`}>
                    <td>
                      {row.network === 'wifi'
                        ? 'Wi-Fi'
                        : row.network === 'cellular'
                          ? '蜂窝网络'
                          : '其他 / 未知'}
                    </td>
                    <td>{row.quality === 'auto' ? '自动' : row.quality}</td>
                    <td>
                      {row.started.toLocaleString()} /{' '}
                      {row.failed.toLocaleString()}
                    </td>
                    <td>{row.startupP50Ms?.toLocaleString() ?? '—'}</td>
                    <td>{row.startupP95Ms?.toLocaleString() ?? '—'}</td>
                    <td>{row.authorizationP95Ms?.toLocaleString() ?? '—'}</td>
                    <td>{row.sourceToFrameP95Ms?.toLocaleString() ?? '—'}</td>
                    <td>{row.bufferEvents.toLocaleString()}</td>
                    <td>{row.bufferMs.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty compact">当天暂无播放性能样本</div>
        )}
      </State>
    </section>
  );
}
