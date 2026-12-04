import { useState } from 'react';
import type {
  CreatorOverview,
  CreatorSale,
  CreatorSalesDay,
  CreatorWork,
  CreatorWorkPerformance,
} from '@shortvideo/contracts';

const count = new Intl.NumberFormat('zh-CN');
const percent = new Intl.NumberFormat('zh-CN', {
  style: 'percent',
  maximumFractionDigits: 1,
  signDisplay: 'exceptZero',
});
const signedCount = new Intl.NumberFormat('zh-CN', {
  signDisplay: 'exceptZero',
});
const dayLabel = new Intl.DateTimeFormat('en-US', {
  month: '2-digit',
  day: '2-digit',
});

function money({ currency, netMinor }: CreatorSale) {
  const amount = BigInt(netMinor);
  const whole = currency === 'JPY' ? amount : amount / 100n;
  const fraction = (amount % 100n).toString().padStart(2, '0');
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency })
    .formatToParts(whole)
    .map((part) => (part.type === 'fraction' ? fraction : part.value))
    .join('');
}

function Sales({ sales }: { sales: CreatorSale[] }) {
  return sales.length ? (
    <ul className="sales">
      {sales.map((sale) => (
        <li key={sale.currency}>
          {money(sale)} <small>{sale.currency}</small>
        </li>
      ))}
    </ul>
  ) : (
    <span className="muted">暂无销售</span>
  );
}

function countChange(current: number, previous: number) {
  return previous === 0
    ? signedCount.format(current)
    : percent.format((current - previous) / previous);
}

function Change({ current, previous }: { current: number; previous: number }) {
  return (
    <span className={'change' + (current > previous ? ' gain' : '')}>
      {countChange(current, previous)}
    </span>
  );
}

function Poster({ work }: { work: CreatorWorkPerformance }) {
  const [failed, setFailed] = useState<string | null>(null);
  const cover = work.coverUrl;
  return (
    <div
      className="poster"
      title={
        !cover ? '未设置封面' : cover === failed ? '封面加载失败' : undefined
      }
    >
      {cover && cover !== failed && (
        <img
          src={cover}
          alt=""
          loading="lazy"
          onError={() => setFailed(cover)}
        />
      )}
    </div>
  );
}

function WorkMetadata({ work }: { work: CreatorWorkPerformance }) {
  const details = [
    work.categoryName,
    work.episodeCount === undefined
      ? null
      : '已建 ' + count.format(work.episodeCount) + ' 集',
  ].filter(Boolean);
  return details.length ? <p className="muted">{details.join(' · ')}</p> : null;
}

function SalesChart({
  series,
  sales,
  previous,
  days,
}: {
  series: CreatorSalesDay[];
  sales: CreatorSale[];
  previous: CreatorSale[] | undefined;
  days: number;
}) {
  const [currency, setCurrency] = useState(sales[0]?.currency ?? '');
  const total = sales.find((sale) => sale.currency === currency);
  if (!total) return null;
  const values = series.map((day) => ({
    endsAt: day.endsAt,
    amount: BigInt(
      day.sales.find((sale) => sale.currency === currency)?.netMinor ?? '0',
    ),
  }));
  const peak = values.reduce(
    (max, value) => (value.amount > max ? value.amount : max),
    0n,
  );
  const previousTotal = BigInt(
    previous?.find((sale) => sale.currency === currency)?.netMinor ?? '0',
  );
  const delta = BigInt(total.netMinor) - previousTotal;
  const rounding = delta < 0n ? -previousTotal / 2n : previousTotal / 2n;
  const change =
    previousTotal > 0n
      ? percent.format(
          Number((delta * 1000n + rounding) / previousTotal) / 1000,
        )
      : null;

  return (
    <section className="sales-panel panel" aria-label="作品净销售额">
      <div className="sales-summary">
        <div className="sales-heading">
          <h2>作品净销售额</h2>
          <p>
            最近 {days} 天 · {currency}
          </p>
        </div>
        <div className="total-money">{money(total)}</div>
        {change ? (
          <p className="sales-comparison">
            <span className="change">{change}</span> 较上一周期
          </p>
        ) : (
          <p className="sales-comparison">已扣除成功退款，按支付币种展示。</p>
        )}
      </div>
      <div className="sales-chart">
        <div className="chart-heading">
          <strong>每日净销售额</strong>
          {sales.length > 1 && (
            <select
              value={currency}
              aria-label="净销售额币种"
              onChange={(event) => setCurrency(event.target.value)}
            >
              {sales.map((sale) => (
                <option key={sale.currency}>{sale.currency}</option>
              ))}
            </select>
          )}
          <span className="chart-peak">
            最高 {money({ currency, netMinor: peak.toString() })}
          </span>
        </div>
        <ol className="chart-bars" aria-label={currency + ' 每日净销售额'}>
          {values.map(({ endsAt, amount }, index) => {
            const label = dayLabel.format(new Date(endsAt));
            const accessibleLabel =
              label + ' ' + money({ currency, netMinor: amount.toString() });
            const height = peak > 0n ? Number((amount * 1000n) / peak) / 10 : 0;
            const showDay =
              values.length <= 7 ||
              index % 5 === 0 ||
              index === values.length - 1;
            return (
              <li
                key={endsAt}
                aria-label={accessibleLabel}
                title={accessibleLabel}
              >
                <div className="bar-track" aria-hidden="true">
                  <span style={{ height: height + '%' }} />
                </div>
                <span className="bar-label" aria-hidden="true">
                  {showDay ? label : ''}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

function SalesPanel({ data, days }: { data: CreatorOverview; days: number }) {
  if (data.salesDays?.length && data.sales.length)
    return (
      <SalesChart
        series={data.salesDays}
        sales={data.sales}
        previous={data.previous?.sales}
        days={days}
      />
    );

  return (
    <section className="sales-panel panel" aria-label="作品净销售额">
      <div className="sales-summary">
        <div className="sales-heading">
          <h2>作品净销售额</h2>
          <p>最近 {days} 天</p>
        </div>
        <div className={'total-money' + (data.sales.length ? '' : ' no-sales')}>
          {data.sales.length ? <Sales sales={data.sales} /> : '暂无销售'}
        </div>
        <p className="sales-comparison">
          {data.sales.length
            ? '已扣除成功退款，按支付币种展示。'
            : '有成功支付记录后，将在这里显示净销售额。'}
        </p>
      </div>
    </section>
  );
}

export function Overview({
  data,
  days,
  openWorks,
}: {
  data: CreatorOverview;
  days: number;
  openWorks: () => void;
}) {
  const period = '最近 ' + days + ' 天';
  const topWorks = data.topWorks ?? [];
  return (
    <>
      <SalesPanel data={data} days={days} />
      <section className="metrics" aria-label="作品指标">
        {(
          [
            [
              '已绑定作品',
              data.workCount,
              data.workCount ? '当前绑定' : '当前未绑定剧目',
            ],
            ['播放次数', data.plays, period, data.previous?.plays],
            ['观看人数', data.viewers, period, data.previous?.viewers],
            ['累计追剧', data.favorites, '当前累计'],
          ] as const
        ).map(([label, value, caption, previous]) => (
          <div className="metric panel" key={label}>
            <span>{label}</span>
            <strong>{count.format(value)}</strong>
            <span
              className={
                previous !== undefined && value > previous
                  ? 'gain-text'
                  : undefined
              }
            >
              {previous === undefined
                ? caption
                : countChange(value, previous) + ' 较上一周期'}
            </span>
          </div>
        ))}
      </section>
      <section className="panel performance">
        <header className="report-heading">
          <div>
            <h2>作品表现</h2>
            <p className="muted">
              {data.workCount
                ? topWorks.length
                  ? period + '按播放次数排行'
                  : '按作品查看销售与观看表现。'
                : '绑定作品后，可在这里查看销售与观看表现。'}
            </p>
          </div>
          <button className="secondary" onClick={openWorks}>
            查看我的作品
          </button>
        </header>
        {topWorks.length > 0 && (
          <div className="performance-grid">
            {topWorks.map((work) => (
              <article className="performance-card" key={work.id}>
                <Poster work={work} />
                <div className="performance-details">
                  <h3>{work.title}</h3>
                  <WorkMetadata work={work} />
                  <div className="performance-plays">
                    <span className="muted">播放次数</span>
                    <strong>{count.format(work.plays)}</strong>
                    {work.previousComplete && (
                      <div className="performance-comparison">
                        <Change
                          current={work.plays}
                          previous={work.previousPlays}
                        />
                        <span className="muted">较上一周期</span>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

export function WorkTable({
  onManage,
  works,
  workCount,
  days,
}: {
  onManage: (id: string) => void;
  works: CreatorWork[];
  workCount: number | undefined;
  days: number;
}) {
  if (!works.length)
    return (
      <section className="panel empty empty-works">
        <img src="/empty-works.png" width={160} height={134} alt="" />
        <h2>暂无作品</h2>
        <p>当前账号还没有绑定剧目。</p>
        <div className="empty-help">
          <strong>已有上线作品？</strong>
          <p>将剧名和创作者账号发给运营，核对剧目归属。</p>
        </div>
      </section>
    );

  return (
    <section className="panel table-panel">
      <header className="report-heading">
        <div>
          <h2>作品列表</h2>
          <p className="muted">
            {workCount === undefined
              ? '已绑定作品'
              : '已绑定 ' + count.format(workCount) + ' 部作品'}
          </p>
        </div>
        <span className="change period-badge">最近 {days} 天</span>
      </header>
      <div
        className="table-scroll"
        role="region"
        tabIndex={0}
        aria-label="作品统计表"
      >
        <table>
          <thead>
            <tr>
              <th scope="col">作品</th>
              <th scope="col">净销售额</th>
              <th scope="col">播放次数</th>
              <th scope="col">观看人数</th>
              <th scope="col">累计追剧</th>
              <th scope="col">播放周期变化</th>
            </tr>
          </thead>
          <tbody>
            {works.map((work) => (
              <tr key={work.id}>
                <th scope="row">
                  <div className="work-cell">
                    <Poster work={work} />
                    <div>
                      <strong>{work.title}</strong>
                      <WorkMetadata work={work} />
                      <button
                        className="studio-manage-link"
                        aria-label={'管理剧目 ' + work.title}
                        onClick={() => onManage(work.id)}
                      >
                        管理剧目
                      </button>
                    </div>
                  </div>
                </th>
                <td>
                  <Sales sales={work.sales} />
                </td>
                <td>{count.format(work.plays)}</td>
                <td>
                  {count.format(work.viewers)}
                  {work.previousComplete && (
                    <span
                      className="viewer-change muted"
                      title="观看人数较上一周期"
                    >
                      （
                      {signedCount.format(work.viewers - work.previousViewers)}
                      ）
                    </span>
                  )}
                </td>
                <td>{count.format(work.favorites)}</td>
                <td>
                  {work.previousComplete ? (
                    <Change
                      current={work.plays}
                      previous={work.previousPlays}
                    />
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer className="table-note muted">
        {workCount === undefined ? '本页' : '共'}{' '}
        {count.format(workCount ?? works.length)} 部作品
        {works.some((work) => !work.previousComplete) && (
          <span>绑定时间较短的作品将在累积完整上期数据后显示变化。</span>
        )}
      </footer>
    </section>
  );
}
