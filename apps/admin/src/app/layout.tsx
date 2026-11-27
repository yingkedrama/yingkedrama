import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: { default: '映刻 · 运营管理平台', template: '%s · 映刻' },
  description: '映刻短剧内容运营平台',
  icons: { icon: '/favicon.svg' },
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
