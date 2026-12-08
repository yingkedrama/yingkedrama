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
}: {
  drama: Pick<Drama, 'id' | 'title' | 'rowVersion' | 'status'>;
  onClose: () => void;
  onSaved: (message: string) => void;
  onConflict: () => void;
}) {
  const offline = drama.status === 'published';
  const action = offline ? '下架' : '重新上架';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflicted, setConflicted] = useState(false);
  return (
    <Modal title={action + '剧目'} onClose={() => !busy && onClose()}>
      <div className="form-stack">
        <p>
          {offline
            ? `下架《${drama.title}》后，观众将无法继续获取该剧的播放授权。已验收的分集将保留，可重新上架。`
            : `重新上架《${drama.title}》后，观众可以按各集的观看规则播放已发布分集。`}
        </p>
        {error && <Notice error>{error}</Notice>}
        <div className="modal-actions">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            variant={offline ? 'danger' : 'primary'}
            disabled={busy || conflicted}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                await api(
                  '/dramas/' + drama.id + (offline ? '/offline' : '/restore'),
                  {
                    method: 'POST',
                    body: { rowVersion: drama.rowVersion },
                  },
                );
                onSaved(`《${drama.title}》已${action}。`);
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
