const brands = {
  hulaquan: {
    id: 'hulaquan',
    version: null,
    name: '呼拉圈',
    title: '呼拉圈 HulaHoop',
    appId: '__UNI__117FC0E',
    scheme: 'com.yingke.drama',
    storage: 'hulahoop',
    web: 'https://app.hulaquan.tv',
    creator: 'https://hulaquan.tv',
    media: 'media.hulaquan.tv',
    api: 'https://api.hulaquan.tv/api/v1',
  },
  ouba: {
    id: 'ouba',
    version: { code: 4, name: '0.1.3' },
    name: '藕吧',
    title: '藕吧',
    appId: '__UNI__2A3116D',
    scheme: 'com.ouba.drama',
    storage: 'ouba',
    web: 'https://app.oouba.tv',
    creator: 'https://creator.oouba.tv',
    media: 'media.oouba.tv',
    api: 'https://api.oouba.tv/api/v1',
  },
} as const;

export function brandFor(id: string | undefined) {
  if (id === undefined || id === 'hulaquan') return brands.hulaquan;
  if (id === 'ouba') return brands.ouba;
  throw new Error('Unknown application brand');
}
