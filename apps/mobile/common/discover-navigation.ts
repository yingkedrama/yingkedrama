export const discoverTheaterKey = 'hulahoop.discover.theater';

export function openDiscover(showTheater = false) {
  uni.setStorageSync(discoverTheaterKey, showTheater);
  uni.switchTab({ url: '/pages/discover/index' });
}
