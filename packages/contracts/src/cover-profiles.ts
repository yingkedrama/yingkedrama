export const coverProfiles = [
  {
    key: 'poster',
    label: '剧目主海报',
    width: 1080,
    height: 1620,
    ratio: '2:3',
  },
  {
    key: 'ranking',
    label: '榜单图片',
    width: 1080,
    height: 1350,
    ratio: '4:5',
  },
  {
    key: 'featured',
    label: '首页精选',
    width: 1440,
    height: 1200,
    ratio: '6:5',
  },
] as const;
export type CoverPurpose = (typeof coverProfiles)[number]['key'];
export type DramaCoverSet = {
  sourceAssetId: string;
  posterAssetId: string;
  rankingAssetId: string;
  featuredAssetId: string;
  rowVersion: string;
};
