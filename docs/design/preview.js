const response = await fetch('screens.json');
if (!response.ok) throw new Error('无法读取设计页面清单');
const screens = await response.json();
const nav = document.getElementById('screens');
const object = document.getElementById('screen');
const canvas = document.getElementById('canvas');
const zoom = document.getElementById('zoom');
let current;

for (const group of ['Admin', 'App']) {
  const title = document.createElement('h2');
  title.textContent = group === 'Admin' ? '运营管理平台' : '短剧 App';
  nav.append(title);
  for (const screen of screens.filter((item) => item.group === group)) {
    const link = document.createElement('a');
    link.href = `#${screen.id}`;
    link.textContent = screen.title;
    nav.append(link);
  }
}

function resize() {
  if (!current) return;
  const available = Math.max(140, canvas.clientWidth - 64);
  const scale =
    zoom.value === 'fit'
      ? Math.min(1, available / current.width)
      : Number(zoom.value);
  object.style.width = `${current.width * scale}px`;
  object.style.height = `${current.height * scale}px`;
}

function show() {
  current =
    screens.find((item) => `#${item.id}` === location.hash) ?? screens[0];
  document.title = `${current.title} · 映刻设计`;
  document.getElementById('title').textContent = current.title;
  document.getElementById('group').textContent =
    `${current.group} / ${current.width} × ${current.height}`;
  document.getElementById('description').textContent = current.description;
  object.data = `screens/${current.id}.svg`;
  object.setAttribute('aria-label', current.title);
  object.classList.toggle('mobile', current.group === 'App');
  const download = document.getElementById('download');
  download.href = object.data;
  download.download = `${current.id}.svg`;
  for (const link of nav.querySelectorAll('a')) {
    if (link.hash === `#${current.id}`)
      link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  resize();
  canvas.scrollTop = 0;
}
window.addEventListener('hashchange', show);
window.addEventListener('resize', resize);
zoom.addEventListener('change', resize);
document.getElementById('copy').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  try {
    const group = current.group.toLowerCase();
    const response = await fetch(`figma-import/yingke-${group}.svg`);
    if (!response.ok) throw new Error('SVG 读取失败');
    await navigator.clipboard.writeText(await response.text());
    button.textContent = '已复制，可粘贴到 Figma';
  } catch {
    button.textContent = '复制失败，请下载 SVG 导入';
  }
});
show();
