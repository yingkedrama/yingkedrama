// The first column is the original palette, including legacy shade variants.
// Only these tokens change. Status, payment, medal and poster colors are shared.
const palette = [
  [
    '201420 211622 241824 241b28 251624 251625 251626 251926 251c24 251d29 261d25 2b1b27 2d1b2a 2f1c2b',
    '171719',
  ],
  ['100c12 100d13 100e16', '1f1c22'],
  ['1d171f 1e1921 2a202b', '272330'],
  [
    '301528 302332 32162a 32212e 322332 322432 32243a 33212f 33232f 332633 332733 361b2b 392634 392c38 3b2336 3d293a 402734 412830',
    '322c40',
  ],
  [
    '382d3b 423545 462435 472336 493746 493849 4b394f 533346 574855 584454 584858 592f44',
    '473b58',
  ],
  [
    '60424f 64505d 65495b 675864 68455b 695060 695b69 6c3b59 6d626b 715364 74465e 745565 77395a 786776 79516a 79596a 796775 80616c 806576 806577',
    '786a91',
  ],
  ['806f7c 80717e 866778 867c89 8f7584 a27f93 bc759f', '91879f'],
  [
    '821548 841044 854667 86164d 864361 8b2057 8b2157 914262 981954 a51a61 a71966 a81459 aa1558 ab1857 ab205c ac2065 ad2052 ad2c6b',
    '694398',
  ],
  [
    'b51961 b7175f b7195e b8125e bb1464 bb185f bd155f bd1b60 be1963 be1964 bf1966 bf216b c21160 c41b69 c51966 c51c65 c81c68 c91c68 cf237a d32a78 d51b69 d82f80 d92373 db0059 dc146d de287e df1672 df1c7e df2581 df2683 df2d82 e12380 e3388b',
    '7e54b9',
  ],
  ['ee4095 f348a1 f54fa3 f54fa4 f550a5 ff3980 ff409a', '8e76c9'],
  [
    'f564b6 f86aad f964a8 f967aa f968b0 fa66ab fa68a8 fa6bb0 fc68ac ff72b6',
    'b189e7',
  ],
  [
    'b797aa c58eaa cbbcc9 cbbdca d7bdce d7c9d6 d7cbd3 dbc3d2 dec8d6 e4b2cf e898bc f6c0dd f7c8e1 f9a6d0 ff9ccc ffaed3 ffb4db',
    'c7b8ed',
  ],
  [
    'e4d8e0 e7d9e1 ebdde8 ecd5e4 ecd8e6 edc7da eddee7 eee2ee efd3e2 efdeea f0d7e5 f0ddea f0e4eb f0e5eb f1d9e6 f1e4ed f3d7e8 f3deee f4dce9 f7dbed f9dcea fce1ef fce3ef ffc6e3 ffd2e9 ffdeea',
    'e6dbff',
  ],
  [
    'f5e6ee f6e5ef f7e2ef f7e3f0 f8e1ef f8e5f0 f8e6f0 f9e4ef fae2ee fae3ee fae4ef fae5f0 fae6f0 fae7f1 fae7f2 fae9f3 fbe3ef fbe4ee fbe5ef fce5ef fce5f1 fee5f3 ffe3f2 ffe5f2 ffe8f3 ffe9f3',
    'f1ecf8',
  ],
  [
    'f8f1f7 fbeaf4 fbedf5 fbf4fa fbf5f8 fbf6f9 fcecf5 fcf1f7 fcf4fa fdf0f7 fff0f6 fff0f7 fff0f8 fff1f7 fff1fa fff2f7 fff2f8 fff3f8 fff4f9 fff4fb fff5f9 fff5fc fff6fa fff6fb fff7fc fff9fc',
    'f8f5fe',
  ],
  ['fffafd fffbfd fffcfe fffdfd fffdfe fdfcfd', 'ffffff'],
];
const colors = new Map(
  palette.flatMap(([from, to]) => from.split(' ').map((key) => [key, to])),
);
const gradients = [
  ['#ffb4db, #f54fa4', '#b18aeb, #b188ea'],
  ['#fae9f3, #ffffff', '#f8f5fe, #ffffff'],
  ['#f564b6, #cf237a 60%, #a71966', '#b18aeb, #9472d0 60%, #7e54b9'],
  ['rgba(28, 16, 29, 0.64)', 'rgba(71, 59, 88, 0.57)'],
  ['rgba(228, 37, 142, .65)', 'rgba(142, 118, 201, .45)'],
  ['rgba(245, 79, 164, 0.28)', 'rgba(142, 118, 201, 0.28)'],
  ['rgba(172, 32, 101, .18)', 'rgba(126, 84, 185, .18)'],
  ['rgba(255,249,252,0)', 'rgba(248,245,254,0)'],
];
export function themeSource(text, file, brand) {
  if (brand.id === 'hulaquan') return text;
  if (file.endsWith('pages.json'))
    text = text.replace(
      '"selectedColor": "#a81459"',
      '"selectedColor": "#b189e7"',
    );
  if (file.endsWith('pages/profile/index.uvue'))
    text = text
      .replaceAll('#ffedb4', '#f1f6dc')
      .replaceAll('#fff3df', '#f6fae8')
      .replaceAll('#fff9e6', '#f6fae8');
  if (file.endsWith('checkin-sheet.uvue'))
    text = text
      .replaceAll('#fff4b9', '#f1f6dc')
      .replaceAll('#ffd28e', '#e5efbc')
      .replaceAll('#e5a24d', '#acbf68')
      .replaceAll('#773d26', '#748632');
  for (const [from, to] of gradients) text = text.replaceAll(from, to);
  return text.replace(/#([a-f0-9]{6})\b/gi, (value, hex) =>
    colors.has(hex.toLowerCase()) ? '#' + colors.get(hex.toLowerCase()) : value,
  );
}
