import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { parse } from 'csv-parse/sync';
import { fromBuffer } from 'yauzl';
import { ApiError } from '../errors';
export interface BillRow {
  reference: string;
  orderId?: string;
  transactionId: string;
  amountMinor: number;
  currency: string;
  kind: 'payment' | 'refund';
}
const invalid = () =>
  new ApiError(409, 'BILL_INVALID', '账单格式或安全校验失败');
const blocked = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['192.0.0.0', 24],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['::ffff:0:0', 96],
] as const)
  blocked.addSubnet(ip, bits, 'ipv6');
export async function downloadBill(
  value: string,
  hosts: string[],
  headers: Record<string, string> = {},
): Promise<Buffer> {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    !hosts.includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash
  )
    throw invalid();
  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  const addresses = await Promise.race([
    lookup(url.hostname, { all: true }),
    new Promise<never>((_resolve, reject) => {
      dnsTimer = setTimeout(() => reject(invalid()), 10000);
    }),
  ]).finally(() => clearTimeout(dnsTimer));
  if (
    !addresses.length ||
    addresses.some((a) =>
      blocked.check(a.address, isIP(a.address) === 4 ? 'ipv4' : 'ipv6'),
    )
  )
    throw invalid();
  const address = addresses[0];
  if (!address) throw invalid();
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers,
        lookup: (_host, options, cb) =>
          options.all
            ? cb(null, [address])
            : cb(null, address.address, address.family),
        signal: AbortSignal.timeout(30000),
      },
      (res) => {
        if (
          res.statusCode !== 200 ||
          Number(res.headers['content-length'] ?? 0) > 16 * 1024 * 1024
        ) {
          res.destroy();
          reject(invalid());
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 16 * 1024 * 1024) {
            res.destroy(invalid());
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', () => reject(invalid()));
      },
    );
    req.on('error', () =>
      reject(new ApiError(503, 'BILL_DOWNLOAD_FAILED', '账单下载失败')),
    );
  });
}
export function unzipBill(buffer: Buffer): Promise<Buffer[]> {
  return new Promise((resolve, reject) =>
    fromBuffer(
      buffer,
      { lazyEntries: true, validateEntrySizes: true },
      (error, zip) => {
        if (error || !zip) {
          reject(invalid());
          return;
        }
        let count = 0,
          total = 0;
        const files: Buffer[] = [];
        const fail = () => {
          zip.close();
          reject(invalid());
        };
        zip.on('error', fail);
        zip.on('end', () => resolve(files));
        zip.on('entry', (entry) => {
          count++;
          if (
            count > 30 ||
            entry.uncompressedSize > 64 * 1024 * 1024 ||
            entry.fileName.includes('..') ||
            /[\\/]/.test(entry.fileName) ||
            entry.generalPurposeBitFlag & 1
          ) {
            fail();
            return;
          }
          // No extraction to disk. Only the provider's detailed business CSV is parsed.
          if (
            !entry.fileName.endsWith('.csv') ||
            !entry.fileName.includes('业务明细')
          ) {
            zip.readEntry();
            return;
          }
          zip.openReadStream(entry, (err, stream) => {
            if (err || !stream) {
              fail();
              return;
            }
            const chunks: Buffer[] = [];
            stream.on('data', (chunk: Buffer) => {
              total += chunk.length;
              if (total > 64 * 1024 * 1024) {
                stream.destroy();
                fail();
                return;
              }
              chunks.push(chunk);
            });
            stream.on('error', fail);
            stream.on('end', () => {
              files.push(Buffer.concat(chunks));
              zip.readEntry();
            });
          });
        });
        zip.readEntry();
      },
    ),
  );
}
function minor(value: string): number {
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(value)) throw invalid();
  const [whole = '0', part = ''] = value.split('.');
  return Number(whole) * 100 + Number(part.padEnd(2, '0'));
}
export function parseTradeBill(
  buffer: Buffer,
  provider: 'wechat' | 'alipay',
): BillRow[] {
  if (buffer.length > 16 * 1024 * 1024) throw invalid();
  const decoded = new TextDecoder(provider === 'alipay' ? 'gb18030' : 'utf-8', {
    fatal: true,
  }).decode(buffer);
  let count = 0;
  const records = parse(decoded, {
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
    max_record_size: 16384,
    on_record: (record: string[]) => {
      if (++count > 100100 || record.length > 64) throw invalid();
      return record;
    },
  }) as string[][];
  if (records.length > 100100) throw invalid();
  const clean = (value: string) => value.trim().replace(/^`/, '');
  const header = records.findIndex((r) =>
    r.some(
      (c) =>
        clean(c) ===
        (provider === 'wechat' ? '微信支付订单号' : '支付宝交易号'),
    ),
  );
  if (header < 0) throw invalid();
  const columns = (records[header] ?? []).map(clean);
  const field = (row: string[], names: string[], required = true) => {
    const index = columns.findIndex((c) => names.includes(c));
    if (index < 0) {
      if (required) throw invalid();
      return '';
    }
    return clean(row[index] ?? '');
  };
  const result: BillRow[] = [];
  for (const row of records.slice(header + 1)) {
    if (row.length !== columns.length) continue;
    const txn = field(
      row,
      provider === 'wechat' ? ['微信支付订单号'] : ['支付宝交易号'],
    );
    if (!txn || txn.startsWith('#')) continue;
    const order = field(row, ['商户订单号']);
    const status = field(
      row,
      provider === 'wechat' ? ['交易状态'] : ['业务类型'],
    );
    const refund =
      provider === 'wechat' ? status === 'REFUND' : status === '退款';
    if (
      !refund &&
      !(provider === 'wechat' ? status === 'SUCCESS' : status === '交易')
    )
      continue;
    const amount = field(
      row,
      refund
        ? provider === 'wechat'
          ? ['申请退款金额', '退款金额', '退款金额(元)']
          : ['订单金额（元）', '订单金额(元)']
        : ['总金额', '订单金额(元)', '订单金额（元）'],
    );
    const refundRef = refund
      ? field(
          row,
          provider === 'wechat' ? ['微信退款单号'] : ['商户业务号'],
          false,
        )
      : '';
    const normalized =
      provider === 'wechat' && /^[a-f0-9]{32}$/.test(order)
        ? order.slice(0, 8) +
          '-' +
          order.slice(8, 12) +
          '-' +
          order.slice(12, 16) +
          '-' +
          order.slice(16, 20) +
          '-' +
          order.slice(20)
        : order;
    result.push({
      reference: refundRef || txn + (refund ? ':refund' : ''),
      ...(/^[a-f0-9-]{36}$/.test(normalized) ? { orderId: normalized } : {}),
      transactionId: txn,
      amountMinor: minor(amount),
      currency: 'CNY',
      kind: refund ? 'refund' : 'payment',
    });
  }
  return result;
}
