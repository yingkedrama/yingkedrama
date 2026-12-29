export function copyDramaLink(
  dramaId: string,
  onCopied: () => void = () => {},
) {
  if (!dramaId) return;
  uni.setClipboardData({
    data: 'https://app.hulaquan.tv/s/' + encodeURIComponent(dramaId),
    showToast: false,
    success: () => {
      onCopied();
      uni.showToast({ title: '已复制剧目链接', icon: 'none' });
    },
    fail: () => uni.showToast({ title: '复制失败，请重试', icon: 'none' }),
  });
}
