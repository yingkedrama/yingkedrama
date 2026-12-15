'use client';

import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { cropProfiles } from '@shortvideo/contracts/cover-profiles';
import type { CropPurpose } from '@shortvideo/contracts/cover-profiles';
import type { DramaCoverUpdate } from '@shortvideo/contracts';
import { centerCrop, cropRect, panCrop } from './geometry';
import type { Crop } from './geometry';
import './styles.css';

type ImageSource = { file: File; bitmap: ImageBitmap };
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
  recovery?: Partial<Record<'poster' | 'ranking' | 'featured', string>>;
  upload: (
    file: File,
    signal: AbortSignal,
    progress: (value: number) => void,
  ) => Promise<string>;
  save: (
    input: DramaCoverUpdate,
    requestKey: string,
    signal: AbortSignal,
  ) => Promise<unknown>;
  onSaved: (purpose: CropPurpose) => void;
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
            ? '底部会叠加剧名和观看按钮，请留出空间。'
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
// A signed URL may expire before lazy loading. Try the authenticated original
// once, then let the user retry explicitly without resetting a pending edit.
type CoverImageProps = {
  src: string;
  recovery?: string | undefined;
  alt: string;
  lazy?: boolean;
};
export function CoverImage(props: CoverImageProps) {
  return <LoadCover key={props.src} {...props} />;
}

function LoadCover({ src, recovery, alt, lazy }: CoverImageProps) {
  const [state, setState] = useState<'initial' | 'recover' | 'failed'>(
    'initial',
  );
  if (state === 'failed')
    return (
      <button
        className="cover-kit__retry"
        type="button"
        aria-label={alt + '加载失败，点击重试'}
        onClick={() => setState(recovery ? 'recover' : 'initial')}
      >
        加载失败
        <br />
        点击重试
      </button>
    );
  return (
    <img
      src={state === 'recover' ? recovery : src}
      alt={alt}
      loading={lazy ? 'lazy' : 'eager'}
      onError={() =>
        setState(
          state === 'initial' && recovery && recovery !== src
            ? 'recover'
            : 'failed',
        )
      }
    />
  );
}

type PreviewProps = Pick<
  CoverCropperProps,
  'images' | 'title' | 'publishedCount' | 'summary' | 'recovery'
> & {
  purpose: CropPurpose;
  source?: ImageSource;
  crop: Crop;
};
function Placements({
  images,
  recovery,
  title,
  publishedCount,
  summary,
  purpose,
  source,
  crop,
}: PreviewProps) {
  function picture(slot: 'poster' | 'featured' | 'ranking') {
    const url = images[slot];
    if (source)
      return <Preview source={source} purpose={purpose} crop={crop} />;
    if (url)
      return <CoverImage src={url} recovery={recovery?.[slot]} alt={title} />;
    return (
      <span className="cover-kit__empty">
        待上传{purpose === 'poster' ? '竖图' : '横图'}
      </span>
    );
  }
  if (purpose === 'featured')
    return (
      <div
        className="cover-kit__previews"
        role="group"
        aria-label="精选展示预览"
      >
        <figure>
          <figcaption>首页精选轮播</figcaption>
          <div className="cover-kit__featured">
            {picture('featured')}
            {(source || images.featured) && (
              <>
                <span className="cover-kit__badge">本周精选</span>
                <div className="cover-kit__copy">
                  <b>{title}</b>
                  {summary && <small>{summary}</small>}
                  <span>立即观看</span>
                </div>
              </>
            )}
          </div>
        </figure>
      </div>
    );
  const episodes = publishedCount > 0 ? publishedCount + ' 集' : '待更新';
  return (
    <div
      className="cover-kit__previews cover-kit__portraits"
      role="group"
      aria-label="常规封面展示预览"
    >
      <figure>
        <figcaption>首页 · 海报及缩略图</figcaption>
        <div className="cover-kit__poster">
          {picture('poster')}
          {(source || images.poster) && (
            <span className="cover-kit__badge">{episodes}</span>
          )}
        </div>
        <b>{title}</b>
      </figure>
      <figure>
        <figcaption>榜单</figcaption>
        <div className="cover-kit__rank">
          <div className="cover-kit__poster">
            {picture(images.ranking ? 'ranking' : 'poster')}
            <span className="cover-kit__number">1</span>
          </div>
          <div>
            <b>{title}</b>
            <small>{episodes}</small>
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

function CoverSlot({
  purpose,
  rowVersion,
  upload,
  save,
  onSaved,
  ...preview
}: CoverCropperProps & { purpose: CropPurpose }) {
  const profile = cropProfiles[purpose];
  const portrait = purpose === 'poster';
  const label = portrait ? '常规封面' : '精选封面';
  const { source, loading, error, setError, choose, clear } = useImageSource();
  const dialog = useRef<HTMLDialogElement>(null);
  const [crop, setCrop] = useState(centerCrop);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const operation = useRef<AbortController | null>(null);
  const sourceId = useRef<string | null>(null);
  const generated = useRef<{
    signature: string;
    file: File;
    id?: string;
    key: string;
  } | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (!source) return;
    const { width, height } = source.bitmap;
    setEditing(width * profile.height !== height * profile.width);
    dialog.current?.showModal();
  }, [source, profile]);

  function closeEditor() {
    dialog.current?.close();
    clear();
    setCrop(centerCrop());
    setEditing(false);
    sourceId.current = null;
    generated.current = null;
    setStatus('');
  }
  async function commit() {
    if (!source || busy || loading) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError('');
    try {
      const signature = JSON.stringify(crop);
      if (generated.current?.signature !== signature) {
        setStatus('正在生成' + label + '…');
        generated.current = {
          signature,
          file: await exportCrop(source, purpose, crop),
          key: crypto.randomUUID(),
        };
      }
      const image = generated.current;
      const send = async (file: File, message: string) => {
        controller.signal.throwIfAborted();
        setStatus(message);
        const id = await upload(file, controller.signal, (n) =>
          setStatus(message + ' ' + Math.round(n) + '%'),
        );
        controller.signal.throwIfAborted();
        return id;
      };
      let input: DramaCoverUpdate;
      if (portrait) {
        sourceId.current ??= await send(source.file, '保存竖版原图');
        image.id ??= await send(image.file, '上传' + label);
        input = {
          rowVersion,
          sourceAssetId: sourceId.current,
          posterAssetId: image.id,
          rankingAssetId: image.id,
        };
      } else {
        image.id ??= await send(image.file, '上传' + label);
        input = { rowVersion, featuredAssetId: image.id };
      }
      setStatus('正在保存' + label + '…');
      await save(input, image.key, controller.signal);
      controller.signal.throwIfAborted();
      closeEditor();
      onSaved(purpose);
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
    <section className="cover-kit__slot" aria-label={label}>
      <header className="cover-kit__header">
        <h3>
          {label} · {profile.ratio}
        </h3>
        <small>{portrait ? '发布必填' : '选填'}</small>
      </header>
      <p className="cover-kit__hint">
        {portrait
          ? '用于首页、剧场、榜单和缩略图'
          : '单独上传横版设计稿，用于精选展示'}
        <br />
        推荐 {profile.width} × {profile.height} px
      </p>
      <Placements {...preview} purpose={purpose} crop={crop} />
      <div className="cover-kit__actions">
        <label className="cover-kit__choose">
          {loading
            ? '正在读取…'
            : (preview.images[purpose] ? '更换' : '上传') +
              (portrait ? '竖图' : '横图')}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            aria-label={'选择' + label + '原图'}
            disabled={busy || loading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void choose(file);
            }}
          />
        </label>
        {portrait && preview.images.source && (
          <a href={preview.images.source} target="_blank" rel="noreferrer">
            查看竖版原图
          </a>
        )}
      </div>
      {!source && error && (
        <p role="alert" className="cover-kit__error">
          {error}
        </p>
      )}
      <dialog
        ref={dialog}
        aria-label={label + '预览与裁剪'}
        className="cover-kit cover-kit__dialog"
        onCancel={(e) => {
          e.preventDefault();
          if (!busy) closeEditor();
        }}
      >
        {source && (
          <>
            <h2>
              {label} · {profile.ratio}
            </h2>
            {editing ? (
              <CropEditor
                source={source}
                active={purpose}
                crop={crop}
                busy={busy}
                update={(change) =>
                  setCrop((value) => ({ ...value, ...change }))
                }
              />
            ) : (
              <p className="cover-kit__hint">
                图片比例符合要求，已保留完整画面。可直接保存或调整裁剪。
              </p>
            )}
            <Placements
              {...preview}
              purpose={purpose}
              crop={crop}
              source={source}
            />
            {status && <p role="status">{status}</p>}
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
                onClick={() => void commit()}
              >
                {busy ? '正在保存…' : '保存' + label}
              </button>
              {!editing && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditing(true)}
                >
                  调整裁剪
                </button>
              )}
              <button type="button" disabled={busy} onClick={closeEditor}>
                取消
              </button>
            </div>
          </>
        )}
      </dialog>
    </section>
  );
}

export function CoverCropper(props: CoverCropperProps) {
  return (
    <section className="cover-kit" aria-label="封面裁剪与预览">
      <h2>封面裁剪与预览</h2>
      <p className="cover-kit__hint">
        竖图与横图分别上传、单独保存，互不影响。支持 JPG、PNG、WebP，每张不超过
        3 MiB。
      </p>
      <div className="cover-kit__slots">
        <CoverSlot {...props} purpose="poster" />
        <CoverSlot {...props} purpose="featured" />
      </div>
    </section>
  );
}
