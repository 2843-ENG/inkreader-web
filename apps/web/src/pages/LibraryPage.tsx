import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BookOpen,
  Check,
  Edit3,
  Folder,
  FolderPlus,
  Library,
  LogOut,
  MoreVertical,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, formatBytes, formatRelative, patchJson, postJson } from '../api';
import { Book, BookGroup } from '../types';

interface UploadItem {
  id: string;
  name: string;
  status: 'uploading' | 'success' | 'error';
  message?: string;
}

type GroupFilter = 'all' | 'ungrouped' | string;

export default function LibraryPage() {
  const [books, setBooks] = useState<Book[]>([]);
  const [groups, setGroups] = useState<BookGroup[]>([]);
  const [filter, setFilter] = useState<GroupFilter>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [menuBookId, setMenuBookId] = useState<string | null>(null);

  // Modals
  const [groupModal, setGroupModal] = useState<{ mode: 'create' | 'rename'; id?: string; name: string } | null>(null);
  const [moveModal, setMoveModal] = useState<Book | null>(null);
  const [editModal, setEditModal] = useState<Book | null>(null);
  const [deleteModal, setDeleteModal] = useState<Book | null>(null);
  const [modalBusy, setModalBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounter = useRef(0);
  const navigate = useNavigate();

  const loadAll = useCallback(async () => {
    try {
      const [bs, gs] = await Promise.all([api<Book[]>('/api/books'), api<BookGroup[]>('/api/groups')]);
      setBooks(bs);
      setGroups(gs);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    api<{ authenticated: boolean }>('/api/auth/status')
      .then((s) => {
        if (!s.authenticated) navigate('/login', { replace: true });
        else loadAll();
      })
      .catch(() => navigate('/login', { replace: true }));
  }, [loadAll, navigate]);

  // Close context menu on outside click
  useEffect(() => {
    if (!menuBookId) return;
    const close = () => setMenuBookId(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuBookId]);

  const uploadFiles = useCallback(
    async (files: FileList | File[]) => {
      const arr = Array.from(files).filter((f) => /\.(epub|txt)$/i.test(f.name));
      if (arr.length === 0) return;
      const targetGroup = filter !== 'all' && filter !== 'ungrouped' ? filter : '';

      for (const f of arr) {
        const itemId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const newItem: UploadItem = { id: itemId, name: f.name, status: 'uploading' };
        setUploads((prev) => [newItem, ...prev].slice(0, 8));
        try {
          const form = new FormData();
          form.append('file', f);
          if (targetGroup) form.append('groupId', targetGroup);
          await postForm('/api/books/upload', form);
          setUploads((prev) => prev.map((u) => (u.id === itemId ? { ...u, status: 'success', message: '已加入书架' } : u)));
        } catch (e: any) {
          setUploads((prev) =>
            prev.map((u) => (u.id === itemId ? { ...u, status: 'error', message: e.message || '导入失败' } : u)),
          );
        }
      }
      loadAll();
    },
    [filter, loadAll],
  );

  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragCounter.current++;
      setDragging(true);
    };
    const onDragLeave = (e: DragEvent) => {
      e.preventDefault();
      dragCounter.current = Math.max(0, dragCounter.current - 1);
      if (dragCounter.current === 0) setDragging(false);
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragCounter.current = 0;
      setDragging(false);
      if (e.dataTransfer?.files?.length) uploadFiles(e.dataTransfer.files);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [uploadFiles]);

  const filteredBooks = useMemo(() => {
    let list = books;
    if (filter === 'ungrouped') list = list.filter((b) => !b.groupId);
    else if (filter !== 'all') list = list.filter((b) => b.groupId === filter);

    if (query.trim()) {
      const q = query.trim().toLowerCase();
      list = list.filter((b) => b.title.toLowerCase().includes(q) || b.author.toLowerCase().includes(q));
    }
    return list;
  }, [books, filter, query]);

  const recentBook = useMemo(() => {
    if (filter !== 'all' || query.trim()) return null;
    return books.find((b) => b.lastReadAt) || null;
  }, [books, filter, query]);

  const groupCounts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const b of books) {
      m[b.groupId || ''] = (m[b.groupId || ''] || 0) + 1;
    }
    return m;
  }, [books]);

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupModal || modalBusy) return;
    setModalBusy(true);
    try {
      if (groupModal.mode === 'create') {
        const g = await postJson<BookGroup>('/api/groups', { name: groupModal.name });
        await loadAll();
        setFilter(g.id);
      } else if (groupModal.id) {
        await patchJson(`/api/groups/${groupModal.id}`, { name: groupModal.name });
        await loadAll();
      }
      setGroupModal(null);
    } catch (err: any) {
      alert(err.message || '操作失败');
    } finally {
      setModalBusy(false);
    }
  };

  const handleDeleteGroup = async (g: BookGroup) => {
    if (!window.confirm(`确定删除分组「${g.name}」吗？组内书籍会回到未分组，不会被删除。`)) return;
    try {
      await api(`/api/groups/${g.id}`, { method: 'DELETE' });
      if (filter === g.id) setFilter('all');
      await loadAll();
    } catch (err: any) {
      alert(err.message || '删除失败');
    }
  };

  const handleMoveBook = async (groupId: string) => {
    if (!moveModal) return;
    setModalBusy(true);
    try {
      await patchJson(`/api/books/${moveModal.id}`, { groupId });
      setMoveModal(null);
      await loadAll();
    } catch (err: any) {
      alert(err.message || '移动失败');
    } finally {
      setModalBusy(false);
    }
  };

  const handleEditBook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editModal) return;
    setModalBusy(true);
    try {
      await patchJson(`/api/books/${editModal.id}`, { title: editModal.title, author: editModal.author });
      setEditModal(null);
      await loadAll();
    } catch (err: any) {
      alert(err.message || '保存失败');
    } finally {
      setModalBusy(false);
    }
  };

  const handleDeleteBook = async () => {
    if (!deleteModal) return;
    setModalBusy(true);
    try {
      await api(`/api/books/${deleteModal.id}`, { method: 'DELETE' });
      setDeleteModal(null);
      await loadAll();
    } catch (err: any) {
      alert(err.message || '删除失败');
    } finally {
      setModalBusy(false);
    }
  };

  const logout = async () => {
    await postJson('/api/auth/logout', {}).catch(() => undefined);
    navigate('/login');
  };

  const currentGroupName =
    filter === 'all'
      ? '全部书籍'
      : filter === 'ungrouped'
        ? '未分组'
        : groups.find((g) => g.id === filter)?.name || '分组';

  return (
    <div className="lib-layout">
      {/* 左侧分组栏 */}
      <aside className="lib-sidebar">
        <div className="brand">
          <div className="brand-icon">
            <BookOpen size={22} />
          </div>
          <div>
            <div className="brand-name">墨阅</div>
            <div className="brand-sub">InkReader Cloud</div>
          </div>
        </div>

        <div className="side-section-title">
          <span>书架分组</span>
          <button
            className="icon-btn small"
            title="新建分组"
            onClick={() => setGroupModal({ mode: 'create', name: '' })}
          >
            <FolderPlus size={16} />
          </button>
        </div>

        <nav className="group-nav">
          <button className={`group-item ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
            <Library size={16} />
            <span className="group-name">全部书籍</span>
            <span className="group-count">{books.length}</span>
          </button>
          <button className={`group-item ${filter === 'ungrouped' ? 'active' : ''}`} onClick={() => setFilter('ungrouped')}>
            <Folder size={16} />
            <span className="group-name">未分组</span>
            <span className="group-count">{groupCounts[''] || 0}</span>
          </button>
          {groups.map((g) => (
            <div key={g.id} className={`group-row ${filter === g.id ? 'active' : ''}`}>
              <button className="group-item" onClick={() => setFilter(g.id)}>
                <Folder size={16} />
                <span className="group-name" title={g.name}>
                  {g.name}
                </span>
                <span className="group-count">{groupCounts[g.id] || 0}</span>
              </button>
              <div className="group-actions">
                <button
                  className="icon-btn tiny"
                  title="重命名分组"
                  onClick={() => setGroupModal({ mode: 'rename', id: g.id, name: g.name })}
                >
                  <Edit3 size={13} />
                </button>
                <button className="icon-btn tiny danger" title="删除分组" onClick={() => handleDeleteGroup(g)}>
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <button className="btn btn-ghost btn-sm" onClick={logout}>
            <LogOut size={15} /> 退出登录
          </button>
        </div>
      </aside>

      {/* 主区域 */}
      <main className="lib-main">
        <header className="lib-topbar">
          <div className="search-box">
            <Search size={17} />
            <input
              placeholder="搜索书名或作者…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button className="icon-btn tiny" onClick={() => setQuery('')}>
                <X size={15} />
              </button>
            )}
          </div>
          <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
            <Upload size={17} /> 上传书籍
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".epub,.txt,application/epub+zip,text/plain"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) uploadFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </header>

        <div className="mobile-group-bar">
          <button className={`chip ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
            全部 ({books.length})
          </button>
          <button className={`chip ${filter === 'ungrouped' ? 'active' : ''}`} onClick={() => setFilter('ungrouped')}>
            未分组
          </button>
          {groups.map((g) => (
            <button
              key={g.id}
              className={`chip ${filter === g.id ? 'active' : ''}`}
              onClick={() => setFilter(g.id)}
            >
              {g.name}
            </button>
          ))}
          <button className="chip" onClick={() => setGroupModal({ mode: 'create', name: '' })}>
            <Plus size={14} /> 新建分组
          </button>
        </div>

        {recentBook && (
          <div className="recent-card" onClick={() => navigate(`/read/${recentBook.id}`)}>
            <div className="recent-cover">
              {recentBook.coverUrl ? <img src={recentBook.coverUrl} alt={recentBook.title} /> : <BookOpen />}
            </div>
            <div className="recent-info">
              <div className="recent-label">最近阅读</div>
              <h2>{recentBook.title}</h2>
              <div className="recent-meta">
                {recentBook.author && <span>{recentBook.author} · </span>}
                {recentBook.progressLabel || `${(recentBook.progressPercent * 100).toFixed(1)}%`}
                <span className="dot-sep">·</span>
                {formatRelative(recentBook.lastReadAt)}
              </div>
              <div className="progress-bar thin">
                <div className="progress-fill" style={{ width: `${Math.round(recentBook.progressPercent * 100)}%` }} />
              </div>
            </div>
            <button className="btn btn-primary recent-btn">继续阅读</button>
          </div>
        )}

        <div className="section-head">
          <h3>{query ? '搜索结果' : currentGroupName}</h3>
          <span className="muted-text">{filteredBooks.length} 本</span>
        </div>

        {loading ? (
          <div className="empty-state">加载中…</div>
        ) : filteredBooks.length === 0 ? (
          <div className="empty-state">
            <BookOpen size={48} strokeWidth={1.2} />
            <p>{books.length === 0 ? '书架空空如也，点击右上角上传 EPUB / TXT 开始阅读吧' : '没有找到相关书籍'}</p>
            {books.length === 0 && (
              <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                <Upload size={16} /> 选择书籍上传
              </button>
            )}
          </div>
        ) : (
          <div className="book-grid">
            {filteredBooks.map((book) => (
              <div key={book.id} className="book-card">
                <div className="book-cover-wrap" onClick={() => navigate(`/read/${book.id}`)}>
                  {book.coverUrl ? (
                    <img src={book.coverUrl} alt={book.title} loading="lazy" />
                  ) : (
                    <div className="cover-fallback">
                      <BookOpen size={32} />
                      <span>{book.title}</span>
                    </div>
                  )}
                  <span className="format-badge">{book.format.toUpperCase()}</span>
                  {book.finished && <span className="finished-badge">已读完</span>}
                </div>
                <div className="book-info">
                  <div className="book-title" title={book.title} onClick={() => navigate(`/read/${book.id}`)}>
                    {book.title}
                  </div>
                  <div className="book-author" title={book.author}>
                    {book.author || (book.progressPercent > 0 ? `${(book.progressPercent * 100).toFixed(0)}%` : formatBytes(book.sizeBytes))}
                  </div>
                  <div className="book-bottom">
                    <div className="progress-bar">
                      <div className="progress-fill" style={{ width: `${Math.round(book.progressPercent * 100)}%` }} />
                    </div>
                    <span className="progress-pct">{Math.round(book.progressPercent * 100)}%</span>
                    <div className="book-menu-anchor" onClick={(e) => e.stopPropagation()}>
                      <button
                        className="icon-btn tiny"
                        title="更多操作"
                        onClick={() => setMenuBookId(menuBookId === book.id ? null : book.id)}
                      >
                        <MoreVertical size={16} />
                      </button>
                      {menuBookId === book.id && (
                        <div className="dropdown-menu">
                          <button
                            onClick={() => {
                              navigate(`/read/${book.id}`);
                            }}
                          >
                            <BookOpen size={14} /> 阅读
                          </button>
                          <button
                            onClick={() => {
                              setMenuBookId(null);
                              setMoveModal(book);
                            }}
                          >
                            <Folder size={14} /> 移动分组
                          </button>
                          <button
                            onClick={() => {
                              setMenuBookId(null);
                              setEditModal({ ...book });
                            }}
                          >
                            <Edit3 size={14} /> 编辑信息
                          </button>
                          <button
                            className="danger-text"
                            onClick={() => {
                              setMenuBookId(null);
                              setDeleteModal(book);
                            }}
                          >
                            <Trash2 size={14} /> 删除书籍
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* 拖拽提示 */}
      {dragging && (
        <div className="drag-overlay">
          <div className="drag-box">
            <Upload size={42} />
            <h3>松开鼠标导入书籍</h3>
            <p>支持 EPUB 和 TXT，可一次拖入多本</p>
          </div>
        </div>
      )}

      {/* 上传进度浮窗 */}
      {uploads.length > 0 && (
        <div className="upload-toast">
          <div className="upload-toast-head">
            <span>文件导入</span>
            <button className="icon-btn tiny" onClick={() => setUploads([])}>
              <X size={14} />
            </button>
          </div>
          {uploads.map((u) => (
            <div key={u.id} className={`upload-row ${u.status}`}>
              <span className="upload-name" title={u.name}>
                {u.name}
              </span>
              <span className="upload-status">
                {u.status === 'uploading' ? '上传中…' : u.status === 'success' ? '完成' : u.message || '失败'}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* 分组新建/重命名弹窗 */}
      {groupModal && (
        <div className="modal-mask" onClick={() => setGroupModal(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={handleCreateGroup}>
            <h3>{groupModal.mode === 'create' ? '新建分组' : '重命名分组'}</h3>
            <input
              className="text-input"
              placeholder="分组名称"
              value={groupModal.name}
              autoFocus
              onChange={(e) => setGroupModal({ ...groupModal, name: e.target.value })}
            />
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setGroupModal(null)}>
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={!groupModal.name.trim() || modalBusy}>
                确定
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 移动分组弹窗 */}
      {moveModal && (
        <div className="modal-mask" onClick={() => setMoveModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>移动「{moveModal.title}」到</h3>
            <div className="radio-list">
              <button className="radio-item" disabled={modalBusy} onClick={() => handleMoveBook('')}>
                <span>未分组</span>
                {!moveModal.groupId && <Check size={16} />}
              </button>
              {groups.map((g) => (
                <button key={g.id} className="radio-item" disabled={modalBusy} onClick={() => handleMoveBook(g.id)}>
                  <span>{g.name}</span>
                  {moveModal.groupId === g.id && <Check size={16} />}
                </button>
              ))}
            </div>
            <div className="modal-actions">
              <button className="btn btn-ghost" onClick={() => setMoveModal(null)}>
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 编辑书籍信息 */}
      {editModal && (
        <div className="modal-mask" onClick={() => setEditModal(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={handleEditBook}>
            <h3>编辑书籍信息</h3>
            <label className="field-label">书名</label>
            <input
              className="text-input"
              value={editModal.title}
              onChange={(e) => setEditModal({ ...editModal, title: e.target.value })}
            />
            <label className="field-label">作者</label>
            <input
              className="text-input"
              value={editModal.author}
              onChange={(e) => setEditModal({ ...editModal, author: e.target.value })}
            />
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setEditModal(null)}>
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={!editModal.title.trim() || modalBusy}>
                保存
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 删除确认 */}
      {deleteModal && (
        <div className="modal-mask" onClick={() => setDeleteModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>删除书籍</h3>
            <p className="modal-desc">
              确定删除《{deleteModal.title}》吗？书籍文件、阅读进度和书签都会一并删除，且不可恢复。
            </p>
            <div className="modal-actions">
              <button className="btn btn-ghost" onClick={() => setDeleteModal(null)}>
                取消
              </button>
              <button className="btn btn-danger" disabled={modalBusy} onClick={handleDeleteBook}>
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

async function postForm(url: string, form: FormData) {
  const res = await fetch(url, { method: 'POST', body: form, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `上传失败 (${res.status})`);
  return data;
}
