'use client';

import { useState } from 'react';
import type { Drama } from '@shortvideo/contracts';
import { api, errorText, RequestError } from '../lib/client';
import { Button, Modal, Notice } from './ui';

export function DramaAvailabilityDialog({
  drama,
  onClose,
  onSaved,
  onConflict,
  draftAction,
}: {
  drama: Drama;
  draftAction?: 'archive' | 'recover';
  onClose: () => void;
  onSaved: (message: string) => void;
  onConflict: () => void;
}) {
  const operation =
    draftAction ?? (drama.status === 'published' ? 'offline' : 'restore');
  const { action, description } = {
    offline: {
      action: '下架',
      description: `下架《${drama.title}》后，观众将无法继续获取该剧的播放授权。已验收的分集将保留，可重新上架。`,
    },
    restore: {
      action: '重新上架',
      description: `重新上架《${drama.title}》后，观众可以按各集的观看规则播放已发布分集。`,
    },
    archive: {
      action: '删除草稿',
      description: `《${drama.title}》及其 ${drama.episodeCount} 集将移至回收站。创作者将无法查看或编辑，可由运营恢复。视频和资料会保留。`,
    },
    recover: {
      action: '恢复草稿',
      description: `《${drama.title}》及其 ${drama.episodeCount} 集将恢复到原剧目列表，仍为草稿，不会自动发布。`,
    },
  }[operation];
  const [key] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflicted, setConflicted] = useState(false);
  return (
    <Modal
      title={draftAction ? action : action + '剧目'}
      onClose={() => !busy && onClose()}
    >
      <div className="form-stack">
        <p>{description}</p>
        {error && <Notice error>{error}</Notice>}
        <div className="modal-actions">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            variant={
              operation === 'offline' || operation === 'archive'
                ? 'danger'
                : 'primary'
            }
            disabled={busy || conflicted}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                await api('/dramas/' + drama.id + '/' + operation, {
                  method: 'POST',
                  ...(draftAction ? { key } : {}),
                  body: {
                    rowVersion: drama.rowVersion,
                    ...(draftAction
                      ? { episodeCount: drama.episodeCount }
                      : {}),
                  },
                });
                onSaved(
                  `《${drama.title}》已${operation === 'archive' ? '移至回收站' : action}。`,
                );
              } catch (failure) {
                setError(errorText(failure));
                if (
                  failure instanceof RequestError &&
                  failure.code === 'VERSION_CONFLICT'
                ) {
                  setConflicted(true);
                  onConflict();
                }
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? '提交中…' : '确认' + action}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
