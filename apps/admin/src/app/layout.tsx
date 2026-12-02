import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: { default: '呼拉圈 · 运营管理平台', template: '%s · 呼拉圈' },
  description: '呼拉圈短剧内容运营平台',
  icons: { icon: '/brand.png' },
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
