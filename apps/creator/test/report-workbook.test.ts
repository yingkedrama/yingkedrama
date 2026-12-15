import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CreatorExport } from '@shortvideo/contracts';
import { reportSheets, reportWorkbook } from '../src/lib/report-workbook';

test('export keeps separate currencies, totals, rolling intervals and literal titles across sheets', async () => {
  const sales = [
    { currency: 'CNY', netMinor: '103' },
    { currency: 'JPY', netMinor: '1200' },
  ];
  const report: CreatorExport = {
    overview: {
      workCount: 2,
      plays: 10,
      viewers: 4,
      favorites: 1,
      sales,
      salesDays: [
        { endsAt: '2026-12-14T05:00:00.000Z', sales: [] },
        { endsAt: '2026-12-15T05:00:00.000Z', sales },
      ],
    },
    works: [true, false].map((previousComplete, idx) => ({
      id: String(idx),
      title: '=1+2 & <中文>',
      plays: 5,
      viewers: 4,
      favorites: idx,
      previousPlays: 0,
      previousViewers: 2,
      previousComplete,
      sales: idx ? [] : sales,
    })),
  };
  const sheets = reportSheets(report);
  assert.deepEqual(
    sheets.map((sheet) => sheet.sheet),
    ['数据总览', '作品明细', '每日销售'],
  );
  assert.equal(sheets[0]?.data[1]?.[6], 4);
  assert.deepEqual(sheets[1]?.data[1]?.[0], {
    type: String,
    value: '=1+2 & <中文>',
    wrap: true,
  });
  assert.deepEqual(sheets[1]?.data[1]?.slice(6, 9), [
    { value: 1.03, format: '#,##0.00' },
    { value: 1200, format: '#,##0' },
    '+5 次',
  ]);
  assert.equal(sheets[1]?.data[2]?.[8], '上期数据不完整');
  assert.deepEqual(sheets[2]?.data[1]?.slice(2), [
    { value: 0, format: '#,##0.00' },
    { value: 0, format: '#,##0' },
  ]);
  assert.equal(sheets[2]?.data[1]?.[1], sheets[2]?.data[2]?.[0]);
  const file = await reportWorkbook(report);
  assert.equal(await file.slice(0, 2).text(), 'PK');
  report.overview.sales = [];
  assert.equal(reportSheets(report)[0]?.data[1]?.at(-1), '暂无销售');
  report.overview.sales = [{ currency: 'CNY', netMinor: '123456789123456789' }];
  assert.equal(reportSheets(report)[0]?.data[1]?.at(-1), '1234567891234567.89');
});
