import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { html } from 'hono/html';
import { uuid } from '@shortvideo/contracts';
import { brand } from '../brand';
import { readDramaShare, readDramaShareCover } from '../services/drama-share';

const unavailable = '剧目暂不可用';
const brandIcon = brand.web + '/static/brand/icon-192.png';

export const dramaShare = new Hono()
  .get('/:id', async (c) => {
    const parsed = uuid.safeParse(c.req.param('id'));
    const id = parsed.success ? parsed.data.toLowerCase() : '';
    const drama = id ? await readDramaShare(id) : undefined;
    const title = drama?.title || unavailable;
    const description =
      drama?.summary.trim().replace(/\s+/g, ' ') || '精彩故事，即刻开启。';
    const url = brand.web + '/s/' + id;
    const image = drama?.cover ? url + '/cover' : brandIcon;
    const watchUrl = brand.web + '/#/pages/detail/index?id=' + id;
    const nonce = randomBytes(18).toString('base64');
    c.header('Cache-Control', 'no-store');
    c.header(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src ${brand.web}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
    );
    return c.html(
      html`<!doctype html>
        <html lang="zh-CN" prefix="og: https://ogp.me/ns#">
          <head>
            <meta charset="utf-8" />
            <meta
              name="viewport"
              content="width=device-width,initial-scale=1"
            />
            <title>${title} · ${brand.name}</title>
            ${drama
              ? html`
                  <link rel="canonical" href="${url}" />
                  <meta name="description" content="${description}" />
                  <meta property="og:type" content="website" />
                  <meta property="og:site_name" content="${brand.name}" />
                  <meta property="og:title" content="${title}" />
                  <meta property="og:description" content="${description}" />
                  <meta property="og:url" content="${url}" />
                  <meta property="og:image" content="${image}" />
                  <meta
                    property="og:image:alt"
                    content="${drama.cover ? title : brand.name}"
                  />
                `
              : html`<meta name="robots" content="noindex" />`}
            <style nonce="${nonce}">
              body {
                margin: 0;
                padding: 32px 20px;
                background: #faf7f9;
                color: #231d24;
                font:
                  16px/1.6 system-ui,
                  sans-serif;
              }
              main {
                max-width: 420px;
                margin: 0 auto;
              }
              img {
                display: block;
                width: auto;
                max-width: 100%;
                height: 240px;
                object-fit: contain;
                object-position: left;
              }
              h1 {
                line-height: 1.2;
                overflow-wrap: anywhere;
              }
              p {
                overflow-wrap: anywhere;
              }
              a {
                display: inline-block;
                padding: 10px 20px;
                background: #451e3c;
                color: #fff;
                border-radius: 24px;
              }
            </style>
          </head>
          <body>
            <main>
              <h1>${title}</h1>
              ${drama
                ? html`
                    <a id="watch" href="${watchUrl}">打开剧目详情</a>
                    <script nonce="${nonce}">
                      location.replace(document.getElementById('watch').href);
                    </script>
                    <p>${description}</p>
                    <img
                      src="${image}"
                      alt="${drama.cover ? title : brand.name}"
                      loading="lazy"
                    />
                  `
                : html`<a href="${brand.web}/">返回首页</a>`}
            </main>
          </body>
        </html>`,
      drama ? 200 : 404,
    );
  })
  .get('/:id/cover', async (c) => {
    const id = uuid.safeParse(c.req.param('id'));
    const drama = id.success
      ? await readDramaShare(id.data.toLowerCase())
      : undefined;
    c.header('Cache-Control', 'no-store');
    if (!drama) return c.text(unavailable, 404);
    const image = drama.cover ? await readDramaShareCover(drama.cover) : null;
    if (!image) return c.redirect(brandIcon, 302);
    return c.body(new Uint8Array(image), 200, { 'Content-Type': 'image/jpeg' });
  });
