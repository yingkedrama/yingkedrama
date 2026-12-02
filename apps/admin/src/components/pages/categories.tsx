'use client';
import { useRef, useState } from 'react';
import type { AdminCategory, Page } from '@shortvideo/contracts';
import { api, errorText, RequestError, useResource } from '../../lib/client';
import { Badge, Button, Field, Modal, Notice, PageHeader, State } from '../ui';

export function Categories() {
  const [cursor, setCursor] = useState('');
  const [editing, setEditing] = useState<AdminCategory | 'new' | null>(null);
  const list = useResource<Page<AdminCategory>>(
    '/categories/manage' + (cursor ? '?cursor=' + cursor : ''),
  );

  return (
    <>
      <PageHeader title="题材管理" subtitle="排序数字越小，题材越靠前。">
        <Button icon="plus" onClick={() => setEditing('new')}>
          新增题材
        </Button>
      </PageHeader>
      <section className="panel">
        <State
          loading={list.loading}
          error={list.error}
          empty={list.data?.items.length === 0}
          emptyTitle="暂无题材"
          emptyText="新增并启用题材后，即可在剧目表单中选择。"
          retry={list.reload}
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">题材名称</th>
                  <th scope="col">排序</th>
                  <th scope="col">状态</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {list.data?.items.map((category) => (
                  <tr key={category.id}>
                    <td>{category.name}</td>
                    <td>{category.sortOrder}</td>
                    <td>
                      <Badge
                        status={category.enabled ? 'enabled' : 'disabled'}
                        label={category.enabled ? '已启用' : '已停用'}
                      />
                    </td>
                    <td>
                      <Button
                        variant="secondary"
                        aria-label={`编辑${category.name}`}
                        onClick={() => setEditing(category)}
                      >
                        编辑
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
        {(cursor || list.data?.nextCursor) && (
          <div className="pagination">
            <span>每页最多 20 条</span>
            {cursor && (
              <Button variant="secondary" onClick={() => setCursor('')}>
                返回首页
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={!list.data?.nextCursor}
              onClick={() => setCursor(list.data?.nextCursor ?? '')}
            >
              下一页
            </Button>
          </div>
        )}
      </section>
      {editing && (
        <CategoryForm
          category={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onReload={list.reload}
          onSaved={() => {
            setEditing(null);
            setCursor('');
            list.reload();
          }}
        />
      )}
    </>
  );
}

function CategoryForm({
  category,
  onClose,
  onReload,
  onSaved,
}: {
  category: AdminCategory | null;
  onClose: () => void;
  onReload: () => void;
  onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflicted, setConflicted] = useState(false);
  const request = useRef<{ key: string; input: string }>(null);

  const close = () => {
    if (busy) return;
    if (conflicted) onReload();
    onClose();
  };

  return (
    <Modal title={category ? '编辑题材' : '新增题材'} onClose={close}>
      <form
        className="form-stack"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || conflicted) return;
          const form = new FormData(event.currentTarget);
          const body = {
            name: String(form.get('name') ?? '').trim(),
            sortOrder: Number(form.get('sortOrder')),
            enabled: form.get('status') === 'enabled',
          };
          setBusy(true);
          setError('');
          try {
            if (category) {
              await api('/categories/' + category.id, {
                method: 'PATCH',
                body: { ...body, rowVersion: category.rowVersion },
              });
            } else {
              const input = JSON.stringify(body);
              if (request.current?.input !== input)
                request.current = { input, key: crypto.randomUUID() };
              await api('/categories', {
                method: 'POST',
                body,
                key: request.current.key,
              });
            }
            onSaved();
          } catch (cause) {
            setError(errorText(cause));
            setConflicted(
              cause instanceof RequestError &&
                cause.code === 'VERSION_CONFLICT',
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Notice error>{error}</Notice>}
        <Field label="题材名称">
          <input
            name="name"
            required
            maxLength={80}
            defaultValue={category?.name}
          />
        </Field>
        <Field label="排序">
          <input
            name="sortOrder"
            type="number"
            min={0}
            max={2_147_483_647}
            step={1}
            required
            defaultValue={category?.sortOrder ?? 0}
          />
        </Field>
        <Field label="状态" hint="停用后，已有剧目会保留该题材。">
          <select
            name="status"
            defaultValue={category?.enabled === false ? 'disabled' : 'enabled'}
          >
            <option value="enabled">启用</option>
            <option value="disabled">停用</option>
          </select>
        </Field>
        <div className="actions">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={close}
          >
            {conflicted ? '关闭并刷新' : '取消'}
          </Button>
          <Button type="submit" disabled={busy || conflicted}>
            {busy ? '正在保存…' : '保存'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
