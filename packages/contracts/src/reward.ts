// Public display names only. Neither the account nor the ledger is selected here.
export function rewardFor(brand: string | undefined) {
  switch (brand) {
    case undefined:
    case 'hulaquan':
      return {
        name: '彩虹圈',
        unit: '个',
        scoreUnit: '圈',
        balanceUnit: '圈',
        icon: '/static/brand/rainbow-circle.png',
        checkinIcon: '/static/brand/checkin-coin-v8.png',
        mascots: '/static/brand/checkin-mascots-v8.png',
        giftArt: '/static/brand/support-pair.png',
        giftMode: 'aspectFill',
      };
    case 'ouba':
      return {
        name: '小藕币',
        unit: '枚',
        scoreUnit: '分',
        balanceUnit: '枚',
        icon: '/static/brand/ouba/coin.png',
        checkinIcon: '/static/brand/ouba/checkin-coin.png',
        mascots: '/static/brand/ouba/checkin-mascots.png',
        giftArt: '/static/brand/ouba/checkin-mascots.png',
        giftMode: 'aspectFit',
      };
    default:
      throw new Error('Unknown reward brand');
  }
}
