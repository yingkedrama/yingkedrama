import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadBill, parseTradeBill, unzipBill } from '../src/adapters/bills';

// Minimal stored ZIP without filesystem extraction; central and local records agree.
function zipFile(name: string, body: Buffer, declaredSize = body.length) {
  const filename = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt16LE(0x800, 6);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(declaredSize, 22);
  local.writeUInt16LE(filename.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt16LE(0x800, 8);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(declaredSize, 24);
  central.writeUInt16LE(filename.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + filename.length, 12);
  end.writeUInt32LE(local.length + filename.length + body.length, 16);
  return Buffer.concat([local, filename, body, central, filename, end]);
}
test('bill URL allowlist rejects credentials, private targets before downloading', async () => {
  for (const url of [
    'http://allowed.test/bill',
    'https://attacker.test/bill',
    'https://user:secret@allowed.test/bill',
    'https://allowed.test:444/bill',
    'https://allowed.test/bill#secret',
  ]) {
    await assert.rejects(downloadBill(url, ['allowed.test']), {
      code: 'BILL_INVALID',
    });
  }
  await assert.rejects(downloadBill('https://127.0.0.1/bill', ['127.0.0.1']), {
    code: 'BILL_INVALID',
  });
});
test('bill ZIP rejects traversal, oversized entries, malformed data and reads only business CSV', async () => {
  const csv = Buffer.from('safe');
  assert.deepEqual(await unzipBill(zipFile('业务明细.csv', csv)), [csv]);
  assert.deepEqual(await unzipBill(zipFile('summary.csv', csv)), []);
  for (const data of [
    zipFile('../业务明细.csv', csv),
    zipFile('业务明细.csv', csv, 65 * 1024 * 1024),
    Buffer.from('not a ZIP'),
  ])
    await assert.rejects(unzipBill(data), { code: 'BILL_INVALID' });
});
test('trade CSV preserves integer currency and refund references and bounds parsing', () => {
  const order = '123456781234123412341234567890ab';
  const header =
    '微信支付订单号,商户订单号,交易状态,总金额,申请退款金额,微信退款单号\n';
  const rows = parseTradeBill(
    Buffer.from(
      header +
        `\`wx1,\`${order},SUCCESS,2.99,0,\nwx1,${order},REFUND,2.99,2.99,refund1\n`,
    ),
    'wechat',
  );
  assert.deepEqual(
    rows.map((r) => [r.kind, r.amountMinor, r.reference]),
    [
      ['payment', 299, 'wx1'],
      ['refund', 299, 'refund1'],
    ],
  );
  assert.equal(rows[0]?.orderId, '12345678-1234-1234-1234-1234567890ab');
  assert.throws(
    () =>
      parseTradeBill(
        Buffer.from(header + `wx1,${order},SUCCESS,2.999,0,\n`),
        'wechat',
      ),
    { code: 'BILL_INVALID' },
  );
  assert.throws(() => parseTradeBill(Buffer.from('a'.repeat(16385)), 'wechat'));
  assert.throws(
    () => parseTradeBill(Buffer.alloc(16 * 1024 * 1024 + 1), 'wechat'),
    { code: 'BILL_INVALID' },
  );
});
