import { useEffect, useRef, useState } from 'react';
import type { CreatorExport } from '@shortvideo/contracts';
import { message, PortalError, request } from '../lib/client';

export function ReportExport({
  days,
  disabled,
  onExit,
}: {
  days: number;
  disabled: boolean;
  onExit: (message: string) => void;
}) {
  const current = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => current.current?.abort(), []);
  async function download() {
    if (current.current || disabled) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError('');
    try {
      const [data, { reportWorkbook }] = await Promise.all([
        request<CreatorExport>(
          'export?days=' + days,
          undefined,
          controller.signal,
        ),
        import('../lib/report-workbook'),
      ]);
      if (controller.signal.aborted) return;
      if (
        !data?.works?.length ||
        data.works.length !== data.overview.workCount ||
        data.overview.salesDays.length !== days
      )
        throw new PortalError('报表数据不完整，请重新导出', 503);
      const file = await reportWorkbook(data);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download =
        '创作者报表-最近' +
        days +
        '天-' +
        new Date().toLocaleDateString('sv-SE') +
        '.xlsx';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (
        failure instanceof PortalError &&
        (failure.status === 401 || failure.status === 403)
      )
        onExit(message(failure));
      else
        setError(
          failure instanceof PortalError
            ? message(failure)
            : '文件生成失败，请重试',
        );
    } finally {
      current.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="primary report-export"
        disabled={disabled || busy}
        aria-busy={busy}
        title="导出统计周期内本人全部作品的 Excel 报表"
        onClick={() => void download()}
      >
        {busy ? '正在导出…' : error ? '重试导出' : '导出数据'}
      </button>
      {error && (
        <span className="export-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
