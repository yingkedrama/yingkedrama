'use client';

import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { coverProfiles } from '@shortvideo/contracts/cover-profiles';
import type {
  CoverPurpose,
  DramaCoverSet,
} from '@shortvideo/contracts/cover-profiles';
import { centerCrop, cropRect, panCrop } from './geometry';
import type { Crop } from './geometry';
import './styles.css';

type ImageSource = { file: File; bitmap: ImageBitmap };
type Frames = Record<CoverPurpose, Crop>;
const initialFrames = (): Frames => ({
  poster: centerCrop(),
  ranking: centerCrop(),
  featured: centerCrop(),
});
export type CoverCropperProps = {
  rowVersion: string;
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
  purpose: CoverPurpose,
  crop: Crop,
) {
  const profile = coverProfiles.find((p) => p.key === purpose);
  if (!profile) return;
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
  purpose: CoverPurpose,
  crop: Crop,
) {
  const profile = coverProfiles.find((p) => p.key === purpose);
  if (!profile) throw new Error('裁剪规格不存在');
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
function Preview({
  source,
  purpose,
  crop,
}: {
  source: ImageSource;
  purpose: CoverPurpose;
  crop: Crop;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const profile =
    coverProfiles.find((p) => p.key === purpose) ?? coverProfiles[0];
  useEffect(() => {
    if (ref.current) paint(ref.current, source.bitmap, purpose, crop);
  }, [source, purpose, crop]);
  return (
    <canvas
      ref={ref}
      width={120}
      height={(120 * profile.height) / profile.width}
      aria-label={profile.label + '裁剪预览'}
    />
  );
}
export function CoverCropper({
  rowVersion,
  images,
  upload,
  save,
  onSaved,
}: CoverCropperProps) {
  const [source, setSource] = useState<ImageSource | null>(null);
  const [frames, setFrames] = useState(initialFrames);
  const [active, setActive] = useState<CoverPurpose>('poster');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const bitmap = useRef<ImageBitmap | null>(null);
  const generation = useRef(0);
  const operation = useRef<AbortController | null>(null);
  const generated = useRef<{
    signature: string;
    files: File[];
    ids: Map<File, string>;
    key: string;
  } | null>(null);
  const sourceId = useRef<string | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const profile =
    coverProfiles.find((p) => p.key === active) ?? coverProfiles[0];
  const crop = frames[active];
  useEffect(
    () => () => {
      generation.current++;
      bitmap.current?.close();
      operation.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (canvas.current && source)
      paint(canvas.current, source.bitmap, active, frames[active]);
  }, [source, frames, active]);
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
      setFrames(initialFrames());
      setActive('poster');
      sourceId.current = null;
      generated.current = null;
      setStatus('');
    } catch (failure) {
      if (next === generation.current)
        setError(failure instanceof Error ? failure.message : '无法读取图片');
    } finally {
      if (next === generation.current) setLoading(false);
    }
  }
  function update(change: Partial<Crop>) {
    setFrames((value) => ({
      ...value,
      [active]: { ...value[active], ...change },
    }));
    setError('');
  }
  function move(event: PointerEvent<HTMLCanvasElement>) {
    const start = drag.current;
    if (!start || !source || busy) return;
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
  async function commit() {
    if (!source || busy || loading) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError('');
    try {
      const signature = JSON.stringify(frames);
      if (generated.current?.signature !== signature) {
        setStatus('正在生成三张裁剪图…');
        const files: File[] = [];
        for (const p of coverProfiles)
          files.push(await exportCrop(source, p.key, frames[p.key]));
        generated.current = {
          signature,
          files,
          ids: new Map(),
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
      const ids: string[] = [];
      for (const [index, file] of batch.files.entries()) {
        let id = batch.ids.get(file);
        if (!id) {
          id = await send(
            file,
            '上传' + (coverProfiles[index]?.label ?? '裁剪图'),
          );
          batch.ids.set(file, id);
        }
        ids.push(id);
      }
      controller.signal.throwIfAborted();
      const [posterAssetId, rankingAssetId, featuredAssetId] = ids;
      if (!posterAssetId || !rankingAssetId || !featuredAssetId)
        throw new Error('三张图尚未上传完整');
      setStatus('正在保存整组图片…');
      await save(
        {
          sourceAssetId: sourceId.current,
          posterAssetId,
          rankingAssetId,
          featuredAssetId,
          rowVersion,
        },
        batch.key,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      setStatus('三张图片已保存');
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
  const lowResolution =
    source &&
    coverProfiles.some((p) => {
      const r = cropRect(
        source.bitmap.width,
        source.bitmap.height,
        p.width / p.height,
        frames[p.key],
      );
      return r.width < p.width || r.height < p.height;
    });
  return (
    <section className="cover-kit" aria-label="三种用途封面裁剪">
      <header className="cover-kit__header">
        <div>
          <h2>一张原图，三种封面</h2>
          <p>分别调整主海报、榜单和首页精选的构图。</p>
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
              if (file) void choose(file);
            }}
          />
        </label>
      </header>
      <p className="cover-kit__hint">
        JPG / PNG / WebP，原图不超过 3
        MiB；原图单独保留，三张图片一起保存后生效。
      </p>
      {source ? (
        <>
          <div className="cover-kit__tabs" role="group" aria-label="裁剪用途">
            {coverProfiles.map((p) => (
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
                拖动图片调整构图，也可以使用右侧滑块精确定位。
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
                    onChange={(e) =>
                      update({ [field]: Number(e.target.value) })
                    }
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
                  ? '首页底部会叠加剧名与观看按钮，请避开人物脸部。'
                  : active === 'ranking'
                    ? '榜单左上角有排名标记，请保留人脸和主体。'
                    : '主海报用于剧场、搜索和追剧列表。'}
              </p>
              {lowResolution && (
                <p className="cover-kit__warning">
                  原图部分区域分辨率不足，导出会放大，建议使用更清晰的原图。
                </p>
              )}
            </div>
          </div>
          <div className="cover-kit__previews">
            {coverProfiles.map((p) => (
              <figure key={p.key}>
                <Preview source={source} purpose={p.key} crop={frames[p.key]} />
                <figcaption>
                  {p.label} · {p.ratio}
                </figcaption>
              </figure>
            ))}
          </div>
          <div className="cover-kit__actions">
            <button
              type="button"
              className="cover-kit__save"
              disabled={busy || loading}
              onClick={() => void commit()}
            >
              {busy ? '正在保存…' : '保存三张图片'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                generation.current++;
                bitmap.current?.close();
                bitmap.current = null;
                setSource(null);
                setError('');
                setStatus('');
                generated.current = null;
                sourceId.current = null;
              }}
            >
              取消本次裁剪
            </button>
          </div>
        </>
      ) : (
        <div className="cover-kit__previews">
          {coverProfiles.map((p) => (
            <figure key={p.key}>
              {images[p.key] ? (
                <img
                  src={images[p.key] ?? ''}
                  alt={'当前' + p.label}
                  style={{ aspectRatio: p.width / p.height }}
                />
              ) : (
                <div
                  className="cover-kit__empty"
                  style={{ aspectRatio: p.width / p.height }}
                >
                  待设置
                </div>
              )}
              <figcaption>
                {p.label} · {p.ratio}
                <small>
                  {p.width} × {p.height} px
                </small>
              </figcaption>
            </figure>
          ))}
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
