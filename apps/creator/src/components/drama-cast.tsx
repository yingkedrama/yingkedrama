'use client';

import { useState } from 'react';
import type { CastMember } from '@shortvideo/contracts';
import { prepareUpload } from '../lib/studio-upload';
import { message } from '../lib/client';

export function DramaCastEditor({
  rows,
  change,
  path,
  disabled,
  uploadState,
}: {
  rows: CastMember[];
  change: (
    rows: CastMember[] | ((previous: CastMember[]) => CastMember[]),
  ) => void;
  path: string;
  disabled: boolean;
  uploadState: (busy: boolean) => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  async function upload(id: string, file: File) {
    setError('');
    setBusy(id);
    uploadState(true);
    const preview = URL.createObjectURL(file);
    try {
      const imageAssetId = await prepareUpload(path, file)(
        () => {},
        new AbortController().signal,
      );
      change((previous) =>
        previous.map((row) =>
          row.id === id ? { ...row, imageAssetId, imageUrl: preview } : row,
        ),
      );
    } catch (failure) {
      URL.revokeObjectURL(preview);
      setError(message(failure));
    } finally {
      setBusy('');
      uploadState(false);
    }
  }
  return (
    <fieldset className="studio-cast" disabled={disabled || !!busy}>
      <legend>角色与演员</legend>
      {rows.map((row, index) => (
        <div className="studio-cast-row" key={row.id}>
          <label>
            演员名
            <input
              required
              maxLength={80}
              value={row.actorName}
              onChange={(event) =>
                change(
                  rows.map((item) =>
                    item.id === row.id
                      ? { ...item, actorName: event.target.value }
                      : item,
                  ),
                )
              }
            />
          </label>
          <label>
            角色名
            <input
              required
              maxLength={80}
              value={row.characterName}
              onChange={(event) =>
                change(
                  rows.map((item) =>
                    item.id === row.id
                      ? { ...item, characterName: event.target.value }
                      : item,
                  ),
                )
              }
            />
          </label>
          {row.imageUrl && (
            <img src={row.imageUrl} alt={row.characterName || '官方人设图'} />
          )}
          <label>
            官方人设图
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void upload(row.id, file);
              }}
            />
          </label>
          <div className="studio-cast-actions">
            {row.imageAssetId && (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  change(
                    rows.map((item) =>
                      item.id === row.id
                        ? { ...item, imageAssetId: null, imageUrl: null }
                        : item,
                    ),
                  )
                }
              >
                移除图片
              </button>
            )}
            <button
              type="button"
              className="secondary"
              disabled={index === 0}
              onClick={() => {
                const ordered = [...rows];
                const previous = ordered[index - 1];
                if (previous) {
                  ordered[index - 1] = row;
                  ordered[index] = previous;
                  change(ordered);
                }
              }}
            >
              上移
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => change(rows.filter((item) => item.id !== row.id))}
            >
              移除角色
            </button>
          </div>
        </div>
      ))}
      {busy && <p role="status">正在上传官方人设图…</p>}
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        className="secondary"
        disabled={rows.length >= 30}
        onClick={() =>
          change([
            ...rows,
            {
              id: crypto.randomUUID(),
              actorName: '',
              characterName: '',
              imageAssetId: null,
              imageUrl: null,
            },
          ])
        }
      >
        添加角色
      </button>
    </fieldset>
  );
}
