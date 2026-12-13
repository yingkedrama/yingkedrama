'use client';

import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { cropProfiles } from '@shortvideo/contracts/cover-profiles';
import type {
  CropPurpose,
  DramaCoverSet,
} from '@shortvideo/contracts/cover-profiles';
import { centerCrop, cropRect, panCrop } from './geometry';
import type { Crop } from './geometry';
import './styles.css';

type ImageSource = { file: File; bitmap: ImageBitmap };
type Frames = Record<CropPurpose, Crop>;
const initialFrames = (): Frames => ({
  poster: centerCrop(),
  featured: centerCrop(),
});
export type CoverCropperProps = {
  rowVersion: string;
  title: string;
  publishedCount: number;
  summary: string;
  images: {
    poster?: string | null;
    ranking?: string | null;
    featured?: string | null;
    source?: string | null;
  };
  upload: (
    file: File,
    signal: AbortSignal,
    progress: (value: number) => void,
  ) => Promise<string>;
  save: (
    input: DramaCoverSet,
    requestKey: string,
    signal: AbortSignal,
  ) => Promise<unknown>;
  onSaved: () => void;
};
function paint(
  canvas: HTMLCanvasElement,
  image: ImageBitmap,
  purpose: CropPurpose,
  crop: Crop,
) {
  const profile = cropProfiles[purpose];
  const rect = cropRect(
    image.width,
    image.height,
    profile.width / profile.height,
    crop,
  );
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持图片裁剪');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(
    image,
    rect.x,
    rect.y,
    rect.width,
    rect.height,
    0,
    0,
    canvas.width,
    canvas.height,
  );
}
async function exportCrop(
  source: ImageSource,
  purpose: CropPurpose,
  crop: Crop,
) {
  const profile = cropProfiles[purpose];
  const canvas = document.createElement('canvas');
  canvas.width = profile.width;
  canvas.height = profile.height;
  paint(canvas, source.bitmap, purpose, crop);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (result) =>
        result ? resolve(result) : reject(new Error('生成裁剪图失败，请重试')),
      'image/jpeg',
      0.9,
    ),
  );
  if (blob.size > 3 * 1024 * 1024)
    throw new Error('裁剪图超过 3 MiB，请使用细节较少的原图');
  return new File(
    [blob],
    source.file.name.replace(/\.[^.]+$/, '').slice(0, 140) +
      '-' +
      purpose +
      '.jpg',
    { type: 'image/jpeg' },
  );
}
function useImageSource() {
  const [source, setSource] = useState<ImageSource | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const bitmap = useRef<ImageBitmap | null>(null);
  useEffect(
    () => () => {
      generation.current++;
      bitmap.current?.close();
    },
    [],
  );
  function clear() {
    generation.current++;
    bitmap.current?.close();
    bitmap.current = null;
    setSource(null);
    setLoading(false);
    setError('');
  }
  async function choose(file: File) {
    const next = ++generation.current;
    setError('');
    setLoading(true);
    try {
      if (
        !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
        !/\.(jpe?g|png|webp)$/i.test(file.name)
      )
        throw new Error('请选择 JPG、PNG 或 WebP 图片');
      if (!file.size || file.size > 3 * 1024 * 1024)
        throw new Error('原图须不超过 3 MiB');
      const image = await createImageBitmap(file, {
        imageOrientation: 'from-image',
      });
      if (next !== generation.current) {
        image.close();
        return;
      }
      if (image.width * image.height > 40_000_000) {
        image.close();
        throw new Error('原图不能超过 4000 万像素');
      }
      bitmap.current?.close();
      bitmap.current = image;
      setSource({ file, bitmap: image });
      return true;
    } catch (failure) {
      if (next === generation.current)
        setError(failure instanceof Error ? failure.message : '无法读取图片');
    } finally {
      if (next === generation.current) setLoading(false);
    }
  }
  return { source, loading, error, setError, choose, clear };
}

function CropEditor({
  source,
  active,
  crop,
  busy,
  update,
}: {
  source: ImageSource;
  active: CropPurpose;
  crop: Crop;
  busy: boolean;
  update: (change: Partial<Crop>) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const profile = cropProfiles[active];
  useEffect(() => {
    if (canvas.current) paint(canvas.current, source.bitmap, active, crop);
  }, [source, crop, active]);
  function move(event: PointerEvent<HTMLCanvasElement>) {
    const start = drag.current;
    if (!start || busy) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const next = panCrop(
      crop,
      source.bitmap.width,
      source.bitmap.height,
      profile.width / profile.height,
      event.clientX - start.x,
      event.clientY - start.y,
      rect.width,
    );
    drag.current = { x: event.clientX, y: event.clientY };
    update(next);
  }
  const rect = cropRect(
    source.bitmap.width,
    source.bitmap.height,
    profile.width / profile.height,
    crop,
  );
  const lowResolution =
    rect.width < profile.width || rect.height < profile.height;
  return (
    <div className="cover-kit__editor">
      <div>
        <div className="cover-kit__stage">
          <canvas
            ref={canvas}
            width={300}
            height={(300 * profile.height) / profile.width}
            aria-label={profile.label + '构图，拖动可调整位置'}
            onPointerDown={(e) => {
              if (busy) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { x: e.clientX, y: e.clientY };
            }}
            onPointerMove={move}
            onPointerUp={() => {
              drag.current = null;
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
            onLostPointerCapture={() => {
              drag.current = null;
            }}
          />
        </div>
        <p className="cover-kit__hint">
          拖动图片调整构图，也可以使用滑块精确定位。
        </p>
      </div>
      <div className="cover-kit__controls">
        <strong>
          {profile.label} · {profile.ratio}
        </strong>
        <p>
          {profile.width} × {profile.height} px
        </p>
        {(['zoom', 'x', 'y'] as const).map((field) => (
          <label key={field}>
            {field === 'zoom'
              ? '缩放'
              : field === 'x'
                ? '水平位置'
                : '垂直位置'}
            <input
              type="range"
              aria-label={
                field === 'zoom'
                  ? '裁剪缩放'
                  : field === 'x'
                    ? '裁剪水平位置'
                    : '裁剪垂直位置'
              }
              min={field === 'zoom' ? 1 : 0}
              max={field === 'zoom' ? 3 : 1}
              step="0.01"
              value={crop[field]}
              disabled={busy}
              onChange={(e) => update({ [field]: Number(e.target.value) })}
            />
          </label>
        ))}
        <button
          type="button"
          disabled={busy}
          onClick={() => update(centerCrop())}
        >
          重置当前构图
        </button>
        <p className="cover-kit__hint">
          {active === 'featured'
            ? '精选图默认居中，底部会叠加剧名和观看按钮。'
            : '榜单左上角有排名标记，请避开人物脸部。'}
        </p>
        {lowResolution && (
          <p className="cover-kit__warning">
            原图部分区域分辨率不足，导出会放大，建议使用更清晰的原图。
          </p>
        )}
      </div>
    </div>
  );
}

function Preview({
  source,
  purpose,
  crop,
}: {
  source: ImageSource;
  purpose: CropPurpose;
  crop: Crop;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const profile = cropProfiles[purpose];
  useEffect(() => {
    if (ref.current) paint(ref.current, source.bitmap, purpose, crop);
  }, [source, purpose, crop]);
  return (
    <canvas
      ref={ref}
      width={480}
      height={(480 * profile.height) / profile.width}
      aria-label={profile.label + '裁剪预览'}
    />
  );
}
type PreviewProps = Pick<
  CoverCropperProps,
  'images' | 'title' | 'publishedCount' | 'summary'
> & {
  source: ImageSource | null;
  frames: Frames;
};
function Placements({
  images,
  title,
  publishedCount,
  summary,
  source,
  frames,
}: PreviewProps) {
  function picture(slot: 'poster' | 'ranking' | 'featured') {
    const purpose = slot === 'ranking' ? 'poster' : slot;
    const url = images[slot] ?? images.poster;
    if (source)
      return (
        <Preview source={source} purpose={purpose} crop={frames[purpose]} />
      );
    if (url) return <img src={url} alt={title} />;
    return <span className="cover-kit__empty">待设置</span>;
  }
  const episodes = publishedCount > 0 ? publishedCount + ' 集' : '待更新';
  return (
    <div
      className="cover-kit__previews"
      role="group"
      aria-label="各板块展示预览"
    >
      <figure>
        <figcaption>
          首页 · 海报及缩略图 <small>{cropProfiles.poster.ratio}</small>
        </figcaption>
        <div className="cover-kit__poster">
          {picture('poster')}
          <span className="cover-kit__badge">{episodes}</span>
        </div>
        <b>{title}</b>
      </figure>
      <figure>
        <figcaption>
          榜单 <small>{cropProfiles.poster.ratio}</small>
        </figcaption>
        <div className="cover-kit__rank">
          <div className="cover-kit__poster">
            {picture('ranking')}
            <span className="cover-kit__number">1</span>
          </div>
          <div>
            <b>{title}</b>
            <small>{episodes}</small>
          </div>
        </div>
      </figure>
      <figure>
        <figcaption>
          首页精选 <small>{cropProfiles.featured.ratio}</small>
        </figcaption>
        <div className="cover-kit__featured">
          {picture('featured')}
          <span className="cover-kit__badge">本周精选</span>
          <div className="cover-kit__copy">
            <b>{title}</b>
            {summary && <small>{summary}</small>}
            <span>立即观看</span>
          </div>
        </div>
      </figure>
    </div>
  );
}

// CP artwork is an optional portrait override, not a second drama cover set.
export function PortraitPicker({
  disabled,
  onSelect,
}: {
  disabled: boolean;
  onSelect: (file: File) => void;
}) {
  const { source, loading, choose, error, setError, clear } = useImageSource();
  const [crop, setCrop] = useState(centerCrop);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (source) dialog.current?.showModal();
  }, [source]);
  async function apply() {
    if (!source || busy) return;
    setBusy(true);
    try {
      const file = await exportCrop(source, 'poster', crop);
      if (!dialog.current?.open) return;
      onSelect(file);
      dialog.current.close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '裁剪失败，请重试');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <label className="cover-kit__choose">
        {loading ? '正在读取…' : '选择并裁剪'}
        <input
          type="file"
          aria-label="选择 CP 榜图片"
          accept="image/jpeg,image/png,image/webp"
          disabled={disabled || loading || busy}
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file && (await choose(file))) setCrop(centerCrop());
          }}
        />
      </label>
      {!source && error && (
        <p role="alert" className="cover-kit__error">
          {error}
        </p>
      )}
      <dialog
        className="cover-kit cover-kit__dialog"
        ref={dialog}
        onClose={clear}
        aria-label="裁剪 CP 榜图片"
      >
        {source && (
          <CropEditor
            source={source}
            active="poster"
            crop={crop}
            busy={busy}
            update={(change) => setCrop((value) => ({ ...value, ...change }))}
          />
        )}
        {error && (
          <p role="alert" className="cover-kit__error">
            {error}
          </p>
        )}
        <div className="cover-kit__actions">
          <button
            type="button"
            className="cover-kit__save"
            disabled={busy}
            onClick={() => void apply()}
          >
            使用这张图片
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => dialog.current?.close()}
          >
            取消
          </button>
        </div>
      </dialog>
    </>
  );
}

export function CoverCropper({
  rowVersion,
  images,
  title,
  publishedCount,
  summary,
  upload,
  save,
  onSaved,
}: CoverCropperProps) {
  const { source, loading, error, setError, choose, clear } = useImageSource();
  const [frames, setFrames] = useState(initialFrames);
  const [active, setActive] = useState<CropPurpose>('poster');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const operation = useRef<AbortController | null>(null);
  const generated = useRef<{
    signature: string;
    files: Record<CropPurpose, File>;
    ids: Partial<Record<CropPurpose, string>>;
    key: string;
  } | null>(null);
  const sourceId = useRef<string | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  async function select(file: File) {
    if (!(await choose(file))) return;
    setFrames(initialFrames());
    setActive('poster');
    sourceId.current = null;
    generated.current = null;
    setStatus('');
  }
  function update(change: Partial<Crop>) {
    setFrames((value) => ({
      ...value,
      [active]: { ...value[active], ...change },
    }));
    setError('');
  }
  async function commit() {
    if (!source || busy || loading) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError('');
    try {
      const signature = JSON.stringify(frames);
      if (generated.current?.signature !== signature) {
        setStatus('正在生成竖版封面和精选图…');
        generated.current = {
          signature,
          files: {
            poster: await exportCrop(source, 'poster', frames.poster),
            featured: await exportCrop(source, 'featured', frames.featured),
          },
          ids: {},
          key: crypto.randomUUID(),
        };
      }
      const batch = generated.current;
      if (!batch) return;
      const send = async (file: File, label: string) => {
        setStatus(label);
        const id = await upload(file, controller.signal, (n) =>
          setStatus(label + ' ' + Math.round(n) + '%'),
        );
        controller.signal.throwIfAborted();
        return id;
      };
      if (!sourceId.current)
        sourceId.current = await send(source.file, '保存原图');
      batch.ids.poster ??= await send(batch.files.poster, '上传竖版封面');
      batch.ids.featured ??= await send(batch.files.featured, '上传首页精选');
      controller.signal.throwIfAborted();
      setStatus('正在保存整组图片…');
      await save(
        {
          sourceAssetId: sourceId.current,
          posterAssetId: batch.ids.poster,
          rankingAssetId: batch.ids.poster,
          featuredAssetId: batch.ids.featured,
          rowVersion,
        },
        batch.key,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      setStatus('封面已保存');
      onSaved();
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(
          failure instanceof Error ? failure.message : '保存失败，请重试',
        );
        setStatus('');
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <section className="cover-kit" aria-label="封面裁剪与预览">
      <header className="cover-kit__header">
        <div>
          <h2>封面裁剪与预览</h2>
          <p>
            首页、海报、榜单和缩略图共用 3:4 竖版封面。精选图自动居中裁成
            4:3，可单独调整。
          </p>
        </div>
        <label className="cover-kit__choose">
          {loading ? '正在读取…' : source ? '更换原图' : '选择原图并裁剪'}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            aria-label="选择封面原图"
            disabled={busy || loading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void select(file);
            }}
          />
        </label>
      </header>
      <p className="cover-kit__hint">
        JPG / PNG / WebP，原图不超过 3 MiB；原图单独保留，两种比例一起保存。
      </p>
      {source ? (
        <>
          <div className="cover-kit__tabs" role="group" aria-label="裁剪用途">
            {Object.values(cropProfiles).map((p) => (
              <button
                key={p.key}
                type="button"
                aria-pressed={active === p.key}
                disabled={busy}
                onClick={() => setActive(p.key)}
              >
                {p.label} <span>{p.ratio}</span>
              </button>
            ))}
          </div>
          <CropEditor
            key={active}
            source={source}
            active={active}
            crop={frames[active]}
            busy={busy}
            update={update}
          />
        </>
      ) : null}
      <Placements
        images={images}
        title={title}
        publishedCount={publishedCount}
        summary={summary}
        source={source}
        frames={frames}
      />
      {source && (
        <div className="cover-kit__actions">
          <button
            type="button"
            className="cover-kit__save"
            disabled={busy || loading}
            onClick={() => void commit()}
          >
            {busy ? '正在保存…' : '保存封面'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              clear();
              setStatus('');
              generated.current = null;
              sourceId.current = null;
            }}
          >
            取消本次裁剪
          </button>
        </div>
      )}
      {!source && images.source && (
        <a href={images.source} target="_blank" rel="noreferrer">
          查看保留的原图
        </a>
      )}
      {status && <p role="status">{status}</p>}
      {error && (
        <p role="alert" className="cover-kit__error">
          {error}
        </p>
      )}
    </section>
  );
}
