import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BookOpen,
  Check,
  Edit3,
  FolderOpen,
  Info,
  LogOut,
  MoreVertical,
  PenLine,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, patchJson, postJson } from '../api';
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
  const [searching, setSearching] = useState(false);
  const [loading, setLoading] = useState(true);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [bookMenu, setBookMenu] = useState<{ book: Book; x: number; y: number } | null>(null);
  const [infoBook, setInfoBook] = useState<Book | null>(null);

  // Modals
  const [groupManagerOpen, setGroupManagerOpen] = useState(false);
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

  // Close floating menu on outside click / Escape
  useEffect(() => {
    if (!bookMenu) return;
    const close = () => setBookMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBookMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [bookMenu]);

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

  const groupCounts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const b of books) {
      m[b.groupId || ''] = (m[b.groupId || ''] || 0) + 1;
    }
    return m;
  }, [books]);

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
    if (filter !== 'all' || searching || query.trim()) return null;
    return books.find((b) => b.lastReadAt) || null;
  }, [books, filter, searching, query]);

  const selectedGroupName =
    filter === 'all' ? null : filter === 'ungrouped' ? '未分组' : groups.find((g) => g.id === filter)?.name || '全部书籍';

  const sectionTitle = query.trim() ? '搜索结果' : selectedGroupName || '全部书籍';

  const openBookMenu = (book: Book, clientX: number, clientY: number) => {
    const w = 188;
    const h = 205;
    const x = Math.min(clientX, window.innerWidth - w - 10);
    const y = Math.min(clientY, window.innerHeight - h - 10);
    setBookMenu({ book, x: Math.max(8, x), y: Math.max(8, y) });
  };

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

  const ungroupedCount = groupCounts[''] || 0;

  return (
    <div className="lib-page">
      <div className="lib-container">
        {/* 顶部标题栏 */}
        <header className="lib-header">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="lib-title">墨阅</div>
            <div className="lib-subtitle">{books.length > 0 ? `书架上有 ${books.length} 本书` : '把想读的书放进来'}</div>
          </div>
          <div className="lib-header-actions">
            <button
              className="lib-icon-btn"
              title={searching ? '关闭搜索' : '搜索'}
              onClick={() => {
                const next = !searching;
                setSearching(next);
                if (!next) setQuery('');
              }}
            >
              {searching ? <X size={21} /> : <Search size={21} />}
            </button>
            <button className="lib-add-btn" title="导入书籍（EPUB / TXT）" onClick={() => fileInputRef.current?.click()}>
              <Plus size={19} />
            </button>
            <button className="lib-icon-btn" title="退出登录" onClick={logout} style={{ marginLeft: 2, opacity: 0.7 }}>
              <LogOut size={17} />
            </button>
          </div>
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

        {searching && (
          <div className="lib-search-bar">
            <Search size={16} />
            <input
              placeholder="搜索书名或作者"
              value={query}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button className="lib-icon-btn" style={{ width: 26, height: 26 }} onClick={() => setQuery('')}>
                <X size={14} />
              </button>
            )}
          </div>
        )}

        {/* 分组胶囊栏 */}
        {(books.length > 0 || groups.length > 0) && (
          <div className="group-bar">
            <button className={`group-chip ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
              全部
              <span className="group-chip-count">{books.length}</span>
            </button>
            {groups.map((g) => (
              <button
                key={g.id}
                className={`group-chip ${filter === g.id ? 'active' : ''}`}
                onClick={() => setFilter(g.id)}
              >
                {g.name}
                <span className="group-chip-count">{groupCounts[g.id] || 0}</span>
              </button>
            ))}
            {(ungroupedCount > 0 || filter === 'ungrouped') && (
              <button className={`group-chip ${filter === 'ungrouped' ? 'active' : ''}`} onClick={() => setFilter('ungrouped')}>
                未分组
                <span className="group-chip-count">{ungroupedCount}</span>
              </button>
            )}
            <button className="group-chip" onClick={() => setGroupManagerOpen(true)}>
              <PenLine size={13} style={{ color: 'var(--app-text-soft)' }} />
              管理分组
            </button>
          </div>
        )}

        {/* 继续阅读 */}
        {recentBook && (
          <div className="recent-section">
            <div className="recent-label">继续阅读</div>
            <div className="recent-card" onClick={() => navigate(`/read/${recentBook.id}`)}>
              <div className="recent-cover">
                {recentBook.coverUrl ? (
                  <img src={recentBook.coverUrl} alt={recentBook.title} />
                ) : (
                  <div className="recent-cover-fallback">{recentBook.title.slice(0, 4)}</div>
                )}
              </div>
              <div className="recent-info">
                <div className="recent-title">{recentBook.title}</div>
                <div className="recent-chapter">
                  {recentBook.progressLabel || (recentBook.progressPercent > 0 ? `${Math.round(recentBook.progressPercent * 100)}%` : '尚未开始')}
                </div>
                <div className="recent-progress-row">
                  <div className="recent-track">
                    <div
                      className="recent-fill"
                      style={{ width: `${Math.min(100, Math.max(2, recentBook.progressPercent * 100))}%` }}
                    />
                  </div>
                  <span className="recent-pct">{Math.round(recentBook.progressPercent * 100)}%</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 分区标题 */}
        {books.length > 0 && (
          <div className="lib-section-head">
            <span className="lib-section-title">{sectionTitle}</span>
            <span className="lib-section-count">{filteredBooks.length}</span>
          </div>
        )}

        {/* 书籍网格 */}
        {loading ? (
          <div className="lib-empty">加载中…</div>
        ) : books.length === 0 ? (
          <div className="lib-empty">
            <div className="lib-empty-title">书架空空如也</div>
            <div className="lib-empty-sub">把想读的书放进来（支持 EPUB 和 TXT，也可直接拖拽到页面）</div>
            <button className="btn-primary-pill" onClick={() => fileInputRef.current?.click()}>
              <Plus size={16} /> 导入书籍
            </button>
          </div>
        ) : filteredBooks.length === 0 ? (
          <div className="lib-empty">
            <div className="lib-empty-title">
              {query.trim() ? `没有找到「${query.trim()}」` : `「${selectedGroupName || ''}」里还没有书`}
            </div>
            <div className="lib-empty-sub">
              {query.trim() ? '换个关键词，或切换分组再试试' : '点书籍右下角 ⋯ 或右键菜单可移动到分组'}
            </div>
          </div>
        ) : (
          <div className="book-grid">
            {filteredBooks.map((book) => (
              <div
                key={book.id}
                className="book-cell"
                onClick={() => navigate(`/read/${book.id}`)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openBookMenu(book, e.clientX, e.clientY);
                }}
              >
                <div className="book-cover-box">
                  {book.coverUrl ? (
                    <img src={book.coverUrl} alt={book.title} loading="lazy" />
                  ) : (
                    <div className="recent-cover-fallback" style={{ fontSize: 13, padding: 10 }}>
                      {book.title.slice(0, 4)}
                    </div>
                  )}
                  {book.progressPercent > 0.001 && (
                    <>
                      <div className="book-cover-gradient" />
                      <div
                        className="book-cover-bar"
                        style={{ width: `${Math.min(100, Math.max(3, book.progressPercent * 100))}%` }}
                      />
                    </>
                  )}
                  {book.finished && <span className="book-finished-tag">读完</span>}
                </div>
                <div className="book-cell-bottom">
                  <div className="book-cell-title">{book.title}</div>
                  <button
                    className="book-more-btn"
                    title="更多操作"
                    onClick={(e) => {
                      e.stopPropagation();
                      const r = e.currentTarget.getBoundingClientRect();
                      openBookMenu(book, r.left, r.bottom + 4);
                    }}
                  >
                    <MoreVertical size={15} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 书籍悬浮操作菜单 */}
      {bookMenu && (
        <div
          className="paper-menu"
          style={{ left: bookMenu.x, top: bookMenu.y, width: 180 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="paper-menu-title">{bookMenu.book.title}</div>
          <button
            className="paper-menu-item"
            onClick={() => {
              const id = bookMenu.book.id;
              setBookMenu(null);
              navigate(`/read/${id}`);
            }}
          >
            <BookOpen size={15} /> 开始阅读
          </button>
          <button
            className="paper-menu-item"
            onClick={() => {
              setInfoBook(bookMenu.book);
              setBookMenu(null);
            }}
          >
            <Info size={15} /> 书籍信息
          </button>
          <button
            className="paper-menu-item"
            onClick={() => {
              setMoveModal(bookMenu.book);
              setBookMenu(null);
            }}
          >
            <FolderOpen size={15} /> 移动到分组
          </button>
          <button
            className="paper-menu-item"
            onClick={() => {
              setEditModal({ ...bookMenu.book });
              setBookMenu(null);
            }}
          >
            <Edit3 size={15} /> 编辑信息
          </button>
          <button
            className="paper-menu-item danger"
            onClick={() => {
              setDeleteModal(bookMenu.book);
              setBookMenu(null);
            }}
          >
            <Trash2 size={15} /> 从书架移除
          </button>
        </div>
      )}

      {/* 书籍信息弹窗 */}
      {infoBook && (
        <div className="modal-mask" onClick={() => setInfoBook(null)}>
          <div className="paper-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="paper-dialog-title">{infoBook.title}</div>
            <div className="paper-dialog-desc" style={{ lineHeight: 1.9 }}>
              <div>作者：{infoBook.author || '未知'}</div>
              <div>格式：{infoBook.format.toUpperCase()}</div>
              <div>阅读进度：{Math.round(infoBook.progressPercent * 100)}%</div>
            </div>
            <div className="paper-dialog-actions">
              <button className="btn-text" onClick={() => setInfoBook(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 拖拽提示 */}
      {dragging && (
        <div className="drag-overlay">
          <div className="drag-box">
            <Upload size={38} />
            <h3>松开鼠标导入书籍</h3>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--app-text-soft)' }}>支持 EPUB 和 TXT，可一次拖入多本</p>
          </div>
        </div>
      )}

      {/* 上传进度浮窗 */}
      {uploads.length > 0 && (
        <div className="upload-float">
          <div className="upload-float-head">
            <span>正在导入</span>
            <button className="lib-icon-btn" style={{ width: 24, height: 24 }} onClick={() => setUploads([])}>
              <X size={14} />
            </button>
          </div>
          {uploads.map((u) => (
            <div key={u.id} className={`upload-line ${u.status}`}>
              <span className="upload-line-name" title={u.name}>
                {u.name}
              </span>
              <span className="upload-line-state">
                {u.status === 'uploading' ? '上传中…' : u.status === 'success' ? '完成' : u.message || '失败'}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* 分组管理弹窗 */}
      {groupManagerOpen && (
        <div className="modal-mask" onClick={() => setGroupManagerOpen(false)}>
          <div className="paper-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="paper-dialog-title">分组管理</div>
            {groups.length === 0 ? (
              <div className="paper-dialog-desc">
                还没有分组。
                <br />
                新建分组后，点书籍右下角菜单即可把它移到分组里。
              </div>
            ) : (
              <div style={{ maxHeight: 300, overflowY: 'auto' }}>
                {groups.map((g) => (
                  <div key={g.id} className="gm-row">
                    <div className="gm-info">
                      <div className="gm-name">{g.name}</div>
                      <div className="gm-count">{groupCounts[g.id] || 0} 本书</div>
                    </div>
                    <button
                      className="gm-icon-btn"
                      title="重命名"
                      onClick={() => setGroupModal({ mode: 'rename', id: g.id, name: g.name })}
                    >
                      <Edit3 size={17} />
                    </button>
                    <button
                      className="gm-icon-btn"
                      title="删除分组"
                      style={{ color: 'rgba(179,38,30,0.85)' }}
                      onClick={() => handleDeleteGroup(g)}
                    >
                      <Trash2 size={17} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="gm-divider" />
            <button className="gm-add-row" onClick={() => setGroupModal({ mode: 'create', name: '' })}>
              <Plus size={18} /> 新建分组
            </button>
            <div className="paper-dialog-actions">
              <button className="btn-text" onClick={() => setGroupManagerOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 分组新建/重命名弹窗 */}
      {groupModal && (
        <div className="modal-mask" onClick={() => setGroupModal(null)}>
          <form className="paper-dialog" onClick={(e) => e.stopPropagation()} onSubmit={handleCreateGroup}>
            <div className="paper-dialog-title">{groupModal.mode === 'create' ? '新建分组' : '重命名分组'}</div>
            <input
              className="text-input"
              placeholder="分组名称"
              value={groupModal.name}
              autoFocus
              onChange={(e) => setGroupModal({ ...groupModal, name: e.target.value })}
            />
            <div className="paper-dialog-actions">
              <button type="button" className="btn-text" onClick={() => setGroupModal(null)}>
                取消
              </button>
              <button type="submit" className="btn-primary-pill" disabled={!groupModal.name.trim() || modalBusy}>
                确定
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 移动分组弹窗 */}
      {moveModal && (
        <div className="modal-mask" onClick={() => setMoveModal(null)}>
          <div className="paper-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="paper-dialog-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              移动到分组
            </div>
            <div className="paper-dialog-desc" style={{ marginTop: -8, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {moveModal.title}
            </div>
            <div className="radio-list">
              <button
                className={`radio-item ${!moveModal.groupId ? 'active' : ''}`}
                disabled={modalBusy}
                onClick={() => handleMoveBook('')}
              >
                <span>未分组</span>
                {!moveModal.groupId && <Check size={16} />}
              </button>
              {groups.map((g) => (
                <button
                  key={g.id}
                  className={`radio-item ${moveModal.groupId === g.id ? 'active' : ''}`}
                  disabled={modalBusy}
                  onClick={() => handleMoveBook(g.id)}
                >
                  <span>{g.name}</span>
                  {moveModal.groupId === g.id && <Check size={16} />}
                </button>
              ))}
            </div>
            <div className="paper-dialog-actions">
              <button className="btn-text" onClick={() => setMoveModal(null)}>
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 编辑书籍信息 */}
      {editModal && (
        <div className="modal-mask" onClick={() => setEditModal(null)}>
          <form className="paper-dialog" onClick={(e) => e.stopPropagation()} onSubmit={handleEditBook}>
            <div className="paper-dialog-title">编辑书籍信息</div>
            <label className="paper-field-label" style={{ marginTop: 0 }}>
              书名
            </label>
            <input
              className="text-input"
              value={editModal.title}
              onChange={(e) => setEditModal({ ...editModal, title: e.target.value })}
            />
            <label className="paper-field-label">作者</label>
            <input
              className="text-input"
              value={editModal.author}
              onChange={(e) => setEditModal({ ...editModal, author: e.target.value })}
            />
            <div className="paper-dialog-actions">
              <button type="button" className="btn-text" onClick={() => setEditModal(null)}>
                取消
              </button>
              <button type="submit" className="btn-primary-pill" disabled={!editModal.title.trim() || modalBusy}>
                保存
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 删除确认 */}
      {deleteModal && (
        <div className="modal-mask" onClick={() => setDeleteModal(null)}>
          <div className="paper-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="paper-dialog-title">移除这本书？</div>
            <p className="paper-dialog-desc">
              「{deleteModal.title}」及其阅读进度、书签将从书架和云端存储中删除，操作不可撤销。
            </p>
            <div className="paper-dialog-actions">
              <button className="btn-text" onClick={() => setDeleteModal(null)}>
                取消
              </button>
              <button className="btn-primary-pill" style={{ background: 'var(--app-error)' }} disabled={modalBusy} onClick={handleDeleteBook}>
                移除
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
