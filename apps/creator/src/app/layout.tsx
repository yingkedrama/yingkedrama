import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: '呼拉圈创作者平台',
  description: '查看呼拉圈作品的净销售额、播放表现和观众增长',
  robots: { index: false, follow: false },
  icons: { icon: '/brand.png' },
};

export const dynamic = 'force-dynamic';

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
