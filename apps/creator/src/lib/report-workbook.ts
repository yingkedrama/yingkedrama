import type { CreatorExport, CreatorSale } from '@shortvideo/contracts';
import writeExcelFile from 'write-excel-file/browser';
import type { Cell, Row } from 'write-excel-file/browser';

function table(
  sheet: string,
  headers: string[],
  widths: number[],
  rows: Row[],
) {
  const title: Row = headers.map((value) => ({
    value,
    fontWeight: 'bold',
    textColor: '#FFFFFF',
    backgroundColor: '#912859',
    height: 26,
    alignVertical: 'center',
  }));
  return {
    sheet,
    stickyRowsCount: 1,
    columns: widths.map((width) => ({ width })),
    data: [title, ...rows],
  };
}

// Arithmetic stays in minor units. Excel keeps at most 15 significant digits.
function amount(netMinor: string, currency: string): Cell {
  const minor = BigInt(netMinor);
  const digits = (minor < 0n ? -minor : minor).toString();
  const padded = digits.padStart(3, '0');
  const yen = currency === 'JPY';
  const decimal =
    (minor < 0n ? '-' : '') +
    (yen ? digits : padded.slice(0, -2) + '.' + padded.slice(-2));
  if (digits.length > 15) return decimal;
  return { value: Number(decimal), format: yen ? '#,##0' : '#,##0.00' };
}

export function reportSheets({ overview, works }: CreatorExport) {
  const currencies = overview.sales.map((sale) => sale.currency);
  const moneyHeaders = currencies.length
    ? currencies.map((code) => '净销售额 (' + code + ')')
    : ['净销售额'];
  const moneyWidths = moneyHeaders.map(() => 22);
  const amounts = (sales: CreatorSale[]): Row =>
    currencies.length
      ? currencies.map((code) =>
          amount(sales.find((s) => s.currency === code)?.netMinor ?? '0', code),
        )
      : ['暂无销售'];
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const days = overview.salesDays;
  const intervals = days.map((day) => {
    const end = Date.parse(day.endsAt);
    return [
      clock.format(end - 86400000),
      clock.format(end),
      ...amounts(day.sales),
    ];
  });
  const details: Row[] = works.map((work) => [
    { type: String, value: work.title, wrap: true },
    { type: String, value: work.categoryName ?? '未分类' },
    work.episodeCount ?? 0,
    work.plays,
    work.viewers,
    work.favorites,
    ...amounts(work.sales),
    !work.previousComplete
      ? '上期数据不完整'
      : work.previousPlays === 0
        ? (work.plays > 0 ? '+' : '') + work.plays + ' 次'
        : {
            value: (work.plays - work.previousPlays) / work.previousPlays,
            format: '+0.0%;-0.0%;0%',
          },
    work.previousComplete ? work.viewers - work.previousViewers : null,
    work.id,
  ]);
  return [
    table(
      '数据总览',
      [
        '统计周期',
        '开始时间',
        '截止时间（不含）',
        '时区',
        '作品数量',
        '播放次数',
        '观看人数',
        '累计追剧',
        ...moneyHeaders,
      ],
      [18, 24, 24, 26, 14, 14, 14, 14, ...moneyWidths],
      [
        [
          '最近 ' + days.length + ' 天',
          intervals[0]?.[0],
          intervals.at(-1)?.[1],
          zone,
          overview.workCount,
          overview.plays,
          overview.viewers,
          overview.favorites,
          ...amounts(overview.sales),
        ],
        [],
        [{ value: '统计说明', fontWeight: 'bold', textColor: '#912859' }],
        [
          {
            value:
              '净销售额已扣除确认退款，按原支付币种统计，未扣除费用、税费和平台分成。',
            columnSpan: 8,
          },
        ],
        [
          {
            value:
              '总览观看人数跨作品去重。播放环比在上期为零时显示增加次数。每日按连续 24 小时统计。',
            columnSpan: 8,
          },
        ],
      ],
    ),
    table(
      '作品明细',
      [
        '剧目名称',
        '题材',
        '已建集数',
        '播放次数',
        '观看人数',
        '累计追剧',
        ...moneyHeaders,
        '播放环比',
        '观看人数变化',
        '剧目 ID',
      ],
      [36, 18, 14, 14, 14, 14, ...moneyWidths, 20, 18, 42],
      details,
    ),
    table(
      '每日销售',
      ['开始时间', '截止时间（不含）', ...moneyHeaders],
      [24, 24, ...moneyWidths],
      intervals,
    ),
  ];
}

export async function reportWorkbook(report: CreatorExport) {
  // Keep the portal CSP strict: the async ZIP implementation spawns blob workers.
  return writeExcelFile(reportSheets(report), { worker: false }).toBlob();
}
