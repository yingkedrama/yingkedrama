import { brand, brandIcon } from '../lib/brand';
import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: {
    default: `${brand.name} · 运营管理平台`,
    template: `%s · ${brand.name}`,
  },
  description: `${brand.name}短剧内容运营平台`,
  icons: { icon: brandIcon },
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN" data-brand={brand.id}>
      <body>{children}</body>
    </html>
  );
}
