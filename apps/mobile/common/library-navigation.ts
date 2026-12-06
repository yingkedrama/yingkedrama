export const libraryPurchasedKey = 'hulahoop.library.purchased';

export function openPurchasedLibrary() {
  uni.setStorageSync(libraryPurchasedKey, true);
  uni.switchTab({ url: '/pages/library/index' });
}
