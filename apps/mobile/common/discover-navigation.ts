export const discoverTheaterKey = 'hulahoop.discover.theater';

export function openDiscover(showTheater = false) {
  uni.setStorageSync(discoverTheaterKey, showTheater);
  uni.switchTab({ url: '/pages/discover/index' });
}

export function backToDiscover() {
  if (getCurrentPages().length <= 1) {
    openDiscover();
    return;
  }
  uni.navigateBack({ fail: () => openDiscover() });
}
