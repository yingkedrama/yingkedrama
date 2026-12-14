const poster = {
  key: 'poster',
  label: '竖版封面',
  width: 1080,
  height: 1440,
  ratio: '3:4',
} as const;
const featured = {
  key: 'featured',
  label: '首页精选',
  width: 1440,
  height: 1080,
  ratio: '4:3',
} as const;

// The ranking slot uses the poster crop, not a third editing frame.
export const cropProfiles = { poster, featured } as const;
export const coverProfiles = [
  poster,
  { ...poster, key: 'ranking', label: '榜单图片' },
  featured,
] as const;
export type CoverPurpose = (typeof coverProfiles)[number]['key'];
export type CropPurpose = keyof typeof cropProfiles;
export function isPortraitCover({
  width,
  height,
}: {
  width: number;
  height: number;
}) {
  return width > 0 && width * poster.height === height * poster.width;
}
export function isFeaturedCover({
  width,
  height,
}: {
  width: number;
  height: number;
}) {
  return width > 0 && width * featured.height === height * featured.width;
}
export type DramaCoverSet = {
  sourceAssetId: string;
  posterAssetId: string;
  rankingAssetId: string;
  featuredAssetId: string;
  rowVersion: string;
};
