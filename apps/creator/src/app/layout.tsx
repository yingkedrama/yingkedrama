import { brand, brandIcon } from '../lib/brand';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: `${brand.name}创作者平台`,
  description: `管理${brand.name}剧目、上传分集视频并查看作品数据`,
  robots: { index: false, follow: false },
  icons: { icon: brandIcon },
};

export const dynamic = 'force-dynamic';

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" data-brand={brand.id}>
      <body>{children}</body>
    </html>
  );
}
