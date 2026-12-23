/* MarkdownY 主应用控制器 */
(function () {
  'use strict';

  const DEFAULT_SETTINGS = {
    theme: 'light',
    codeTheme: 'onedark',
    viewMode: 'split',
    splitRatio: 50,
    sidebarVisible: true,
    sidebarWidth: 255,
    editorFont: "'Cascadia Code', 'JetBrains Mono', Consolas, 'Microsoft YaHei', monospace",
    editorSize: 15,
    editorLineHeight: 1.7,
    tabSize: 2,
    showLineNumbers: true,
    wordWrap: true,
    smartEnter: true,
    previewFont: "'Segoe UI', 'Microsoft YaHei UI', 'PingFang SC', sans-serif",
    previewSize: 16,
    previewMaxWidth: '900px',
    codeLineNumbers: true,
    syncScroll: true,
    interactiveTasks: true,
    autoSave: false,
    autoSaveInterval: 15,
    restoreSession: true,
    typewriterMode: false,
    autoPair: true,
    slashComplete: true,
    enableMath: true,
    enableDiagrams: true,
    enableWikiLinks: true,
    lastWorkspace: '',
    recentFiles: [],
    bookmarks: [],
    openTabs: [],
    activeTabPath: ''
  };

  function readSessionToken() {
    const meta = document.querySelector('meta[name="mdy-token"]');
    const val = meta ? (meta.getAttribute('content') || '').trim() : '';
    if (!val || val === '__MDY_TOKEN__') return '';
    return val;
  }

  const SESSION_TOKEN = readSessionToken();

  const state = {
    settings: Object.assign({}, DEFAULT_SETTINGS),
    appRoot: '',
    docsDir: '',
    tabs: [],
    activeTabId: null,
    tabSeq: 1,
    workspaceDir: '',
    workspaceName: '',
    workspaceItems: [],
    expandedFolders: new Set(),
    findMatches: [],
    findIndex: -1,
    findCase: false,
    findRegex: false,
    syncLock: null,
    renderTimer: null,
    autoSaveTimer: null,
    saveSettingsTimer: null,
    gutterTimer: null,
    previewDirty: false,
    suppressInput: false,
    lastGutterLineCount: -1,
    lastGutterWrapWidth: -1,
    lastGutterFontSig: '',
    lineVisualOffsets: null, // 每个逻辑行在自动换行模式下的起始视觉行号数组
    tocItems: [],
    heartbeatWorker: null,
    heartbeatTimer: null,
    // 知识库索引与新交互状态
    wsIndex: { files: [], noteByStem: new Map(), noteByRel: new Map(), knownNotes: new Set(), backlinks: new Map(), tagMap: new Map() },
    wsSearchCase: false,
    wsSearchRegex: false,
    wsSearchTimer: null,
    selectedTag: '',
    zenMode: false,
    preZenViewMode: '',
    graphInstance: null,
    graphMode: 'global',
    cmdItems: [],
    cmdIndex: 0,
    acState: null, // { mode: 'slash'|'wiki', start, end, items, index }
    externalChangedPath: '',
    ignoredExternalMtime: new Map(),
    pendingHeadingJump: '',
    embedCache: new Map(),
    draftSaveTimer: null,
    previewFindRanges: []
  };

  const $ = (id) => document.getElementById(id);

  // ===== API 工具 =====
  function buildAuthHeaders(extra) {
    const headers = Object.assign({}, extra || {});
    if (SESSION_TOKEN) {
      headers['X-MDY-Token'] = SESSION_TOKEN;
    }
    return headers;
  }

  async function apiGet(url) {
    const res = await fetch(url, {
      cache: 'no-store',
      headers: buildAuthHeaders()
    });
    return res.json();
  }

  async function apiPost(url, data) {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
      body: JSON.stringify(data || {})
    });
    return res.json();
  }

  // ===== 路径辅助 =====
  function normalizeWinPath(p) {
    return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '');
  }

  function isSubPath(target, parentDir) {
    const t = normalizeWinPath(target).toLowerCase();
    const d = normalizeWinPath(parentDir).toLowerCase();
    if (!t || !d) return false;
    return t === d || t.startsWith(d + '\\');
  }

  function getRelativeImagePath(imgPath, baseDir) {
    if (!imgPath || !baseDir) return '';
    const normImg = normalizeWinPath(imgPath);
    const normBase = normalizeWinPath(baseDir);
    if (normImg.toLowerCase().startsWith(normBase.toLowerCase() + '\\')) {
      return normImg.slice(normBase.length + 1).replace(/\\/g, '/');
    }
    return '';
  }

  function resolveRelativeLocalPath(baseDir, relHref) {
    if (!baseDir || !relHref) return '';
    const baseParts = normalizeWinPath(baseDir).split('\\').filter(Boolean);
    const relParts = String(relHref).replace(/\//g, '\\').split('\\');
    const stack = baseParts.slice();
    for (let i = 0; i < relParts.length; i++) {
      const seg = relParts[i];
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length > 1) stack.pop();
      } else {
        stack.push(seg);
      }
    }
    return stack.join('\\');
  }

  const DRAFTS_STORAGE_KEY = 'mdy_unsaved_drafts';

  function persistUnsavedDrafts(immediate) {
    clearTimeout(state.draftSaveTimer);
    const writeNow = () => {
      try {
        const drafts = state.tabs
          .filter((t) => !t.path && t.content && t.content.trim().length > 0)
          .map((t) => ({ title: t.title || '未命名.md', content: t.content }));
        if (drafts.length > 0) {
          localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
        } else {
          localStorage.removeItem(DRAFTS_STORAGE_KEY);
        }
      } catch {}
    };
    if (immediate) writeNow();
    else state.draftSaveTimer = setTimeout(writeNow, 600);
  }

  function restoreUnsavedDrafts() {
    try {
      const raw = localStorage.getItem(DRAFTS_STORAGE_KEY);
      if (!raw) return 0;
      const drafts = JSON.parse(raw);
      if (!Array.isArray(drafts) || !drafts.length) return 0;
      let count = 0;
      drafts.forEach((d) => {
        if (!d || typeof d.content !== 'string' || !d.content.trim()) return;
        // 若当前只有一个空白未命名标签页，直接复用它
        if (state.tabs.length === 1 && !state.tabs[0].path && state.tabs[0].content === '') {
          const t = state.tabs[0];
          t.title = d.title || '未命名.md';
          t.content = d.content;
          t.savedContent = '';
          switchTab(t.id);
        } else {
          const tab = createTab({ title: d.title || '未命名.md', content: d.content });
          tab.savedContent = '';
          renderTabs();
        }
        count++;
      });
      return count;
    } catch {
      return 0;
    }
  }

  function escHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ===== Toast 与通用对话框 =====
  function toast(msg, isError) {
    const container = $('toast-container');
    const el = document.createElement('div');
    el.className = 'toast' + (isError ? ' error' : '');
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  function showDialog({ title, message, showInput, defaultValue, okText }) {
    return new Promise((resolve) => {
      const modal = $('dialog-modal');
      const input = $('dialog-input');
      $('dialog-title').textContent = title || '提示';
      $('dialog-message').textContent = message || '';
      $('dialog-ok').textContent = okText || '确定';

      if (showInput) {
        input.classList.remove('hidden');
        input.value = defaultValue || '';
      } else {
        input.classList.add('hidden');
      }

      modal.classList.remove('hidden');
      if (showInput) {
        setTimeout(() => {
          input.focus();
          input.select();
        }, 20);
      } else {
        setTimeout(() => $('dialog-ok').focus(), 20);
      }

      let closed = false;
      function cleanup(val) {
        if (closed) return;
        closed = true;
        modal.classList.add('hidden');
        $('dialog-ok').removeEventListener('click', onOk);
        $('dialog-cancel').removeEventListener('click', onCancel);
        $('dialog-close-x').removeEventListener('click', onCancel);
        modal.removeEventListener('click', onBackdrop);
        document.removeEventListener('keydown', onKey, true);
        resolve(val);
      }

      function onOk() {
        cleanup(showInput ? input.value.trim() : true);
      }
      function onCancel() {
        cleanup(showInput ? null : false);
      }
      function onBackdrop(e) {
        if (e.target === modal) onCancel();
      }
      function onKey(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        } else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
          if (showInput || document.activeElement !== $('dialog-cancel')) {
            e.preventDefault();
            e.stopPropagation();
            onOk();
          }
        }
      }

      $('dialog-ok').addEventListener('click', onOk);
      $('dialog-cancel').addEventListener('click', onCancel);
      $('dialog-close-x').addEventListener('click', onCancel);
      modal.addEventListener('click', onBackdrop);
      document.addEventListener('keydown', onKey, true);
    });
  }

  // ===== 图片灯箱 =====
  function openLightbox(src, alt) {
    const lb = $('image-lightbox');
    const img = $('lightbox-img');
    img.src = src;
    img.alt = alt || '图片预览';
    lb.classList.remove('hidden');
  }

  function closeLightbox() {
    const lb = $('image-lightbox');
    if (lb.classList.contains('hidden')) return;
    lb.classList.add('hidden');
    $('lightbox-img').src = '';
  }

  // ===== 保留原生撤销栈的编辑器文本替换 =====
  function replaceEditorRange(ta, start, end, text) {
    const prevScrollTop = ta.scrollTop;
    const prevScrollLeft = ta.scrollLeft;
    const hadFocus = document.activeElement === ta;

    state.suppressInput = true;
    try {
      ta.focus();
      ta.setSelectionRange(start, end);
      let usedExec = false;
      try {
        if (typeof document.execCommand === 'function') {
          usedExec = document.execCommand('insertText', false, text);
        }
      } catch {
        usedExec = false;
      }
      if (!usedExec) {
        ta.setRangeText(text, start, end, 'end');
      }
    } finally {
      state.suppressInput = false;
    }

    ta.scrollTop = prevScrollTop;
    ta.scrollLeft = prevScrollLeft;
    if (!hadFocus && !document.activeElement) {
      ta.focus();
    }
    onEditorInput();
  }

  // ===== 设置应用与持久化 =====
  function applySettings() {
    const s = state.settings;
    document.documentElement.setAttribute('data-theme', s.theme);
    document.documentElement.setAttribute('data-code-theme', s.codeTheme);

    const edContainer = document.querySelector('.editor-container');
    edContainer.style.setProperty('--ed-font', s.editorFont);
    edContainer.style.setProperty('--ed-size', s.editorSize + 'px');
    edContainer.style.setProperty('--ed-lh', String(s.editorLineHeight));

    const ta = $('editor-textarea');
    ta.style.tabSize = String(s.tabSize);
    ta.classList.toggle('no-wrap', !s.wordWrap);
    ta.classList.toggle('typewriter-mode', Boolean(s.typewriterMode));
    $('editor-gutter').classList.toggle('hidden-ln', !s.showLineNumbers);

    const pv = $('preview-content');
    pv.style.setProperty('--preview-font', s.previewFont);
    pv.style.setProperty('--preview-size', s.previewSize + 'px');
    pv.style.setProperty('--preview-max-width', s.previewMaxWidth);

    const ratio = Math.max(20, Math.min(80, Number(s.splitRatio) || 50));
    $('main-panes').style.setProperty('--split-ratio', ratio + '%');

    // 侧边栏
    const sb = $('sidebar');
    sb.classList.toggle('collapsed', !s.sidebarVisible);
    sb.style.width = s.sidebarWidth + 'px';
    $('sidebar-resizer').classList.toggle('hidden', !s.sidebarVisible);

    // 视图模式
    setViewMode(s.viewMode, true);

    // 状态栏开关
    const syncBtn = $('btn-status-sync');
    syncBtn.classList.toggle('active', s.syncScroll);
    syncBtn.textContent = '同步滚动: ' + (s.syncScroll ? '开' : '关');

    const wrapBtn = $('btn-status-wrap');
    wrapBtn.classList.toggle('active', s.wordWrap);
    wrapBtn.textContent = '自动换行: ' + (s.wordWrap ? '开' : '关');

    syncSettingsModalValues();
    setupAutoSaveTimer();
    updateGutter(true);
    renderCurrentTab();
  }

  function syncSessionTabsToSettings() {
    const savedPaths = state.tabs
      .map((t) => t.path)
      .filter((p) => Boolean(p));
    state.settings.openTabs = savedPaths;
    const active = getActiveTab();
    state.settings.activeTabPath = (active && active.path) ? active.path : '';
  }

  function persistSettings() {
    syncSessionTabsToSettings();
    clearTimeout(state.saveSettingsTimer);
    state.saveSettingsTimer = setTimeout(() => {
      apiPost('/api/settings', state.settings).catch(() => {});
    }, 300);
  }

  function updateSetting(key, val) {
    state.settings[key] = val;
    applySettings();
    persistSettings();
  }

  function syncSettingsModalValues() {
    const s = state.settings;
    document.querySelectorAll('#ui-theme-picker .theme-card').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.themeVal === s.theme);
    });
    $('set-code-theme').value = s.codeTheme;
    $('set-editor-font').value = s.editorFont;
    $('set-editor-size').value = s.editorSize;
    $('val-editor-size').textContent = s.editorSize;
    $('set-editor-lh').value = s.editorLineHeight;
    $('val-editor-lh').textContent = s.editorLineHeight;
    $('set-tab-size').value = String(s.tabSize);
    $('set-line-numbers').checked = s.showLineNumbers;
    $('set-word-wrap').checked = s.wordWrap;
    $('set-smart-enter').checked = s.smartEnter;
    $('set-typewriter').checked = Boolean(s.typewriterMode);
    $('set-autopair').checked = s.autoPair !== false;
    $('set-slash-complete').checked = s.slashComplete !== false;
    $('set-preview-font').value = s.previewFont;
    $('set-preview-size').value = s.previewSize;
    $('val-preview-size').textContent = s.previewSize;
    $('set-preview-width').value = s.previewMaxWidth;
    $('set-code-ln').checked = s.codeLineNumbers;
    $('set-sync-scroll').checked = s.syncScroll;
    $('set-interactive-tasks').checked = s.interactiveTasks;
    $('set-enable-math').checked = s.enableMath !== false;
    $('set-enable-diagrams').checked = s.enableDiagrams !== false;
    $('set-enable-wikilinks').checked = s.enableWikiLinks !== false;
    $('set-autosave').checked = s.autoSave;
    $('set-autosave-interval').value = String(s.autoSaveInterval);
    $('set-restore-session').checked = s.restoreSession;
  }

  function setupAutoSaveTimer() {
    clearInterval(state.autoSaveTimer);
    $('status-autosave').textContent = state.settings.autoSave
      ? `自动保存: ${state.settings.autoSaveInterval}s`
      : '';
    if (!state.settings.autoSave) return;
    state.autoSaveTimer = setInterval(() => {
      state.tabs.forEach((tab) => {
        if (tab.path && !tab.saving && tab.content !== tab.savedContent) {
          saveTab(tab, true);
        }
      });
    }, Math.max(5, Number(state.settings.autoSaveInterval) || 15) * 1000);
  }

  // ===== 视图模式 =====
  function setViewMode(mode, silent, skipStateSave) {
    if (!skipStateSave) {
      state.settings.viewMode = mode;
    }
    const panes = $('main-panes');
    panes.classList.remove('mode-edit', 'mode-split', 'mode-read');
    panes.classList.add('mode-' + mode);
    $('format-toolbar').classList.toggle('is-hidden-in-read', mode === 'read');
    document.querySelectorAll('.toplevel-view-seg .seg-btn, .topbar-center .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    if (mode !== 'edit' && state.previewDirty) {
      renderCurrentTab();
    }
    if (mode !== 'read') {
      clearPreviewFindHighlights();
      requestAnimationFrame(() => updateGutter(true));
    } else if (!$('find-bar').classList.contains('hidden')) {
      computeFindMatches(false);
    }
    if (!silent) persistSettings();
  }

  // ===== 标签页管理 =====
  function getActiveTab() {
    return state.tabs.find((t) => t.id === state.activeTabId) || null;
  }

  function createTab({ title, path, dir, content, encoding, mtime }) {
    const id = 'tab_' + state.tabSeq++;
    const tab = {
      id,
      title: title || '未命名.md',
      path: path || '',
      dir: dir || '',
      content: content || '',
      savedContent: content || '',
      encoding: encoding || 'UTF-8',
      mtime: mtime || '',
      outlinks: null,
      tags: null,
      saving: false,
      scrollTop: 0,
      previewScrollTop: 0
    };
    state.tabs.push(tab);
    switchTab(id);
    if (path) persistSettings();
    return tab;
  }

  function switchTab(id) {
    const prev = getActiveTab();
    const ta = $('editor-textarea');
    const pv = $('preview-pane');
    if (prev) {
      prev.content = ta.value;
      prev.scrollTop = ta.scrollTop;
      prev.previewScrollTop = pv.scrollTop;
    }

    state.activeTabId = id;
    const next = getActiveTab();
    if (next) {
      ta.value = next.content;
      ta.scrollTop = next.scrollTop || 0;
      pv.scrollTop = next.previewScrollTop || 0;
      document.title = `${next.title} - MarkdownY`;
      $('status-path').textContent = next.path || `${next.title}（未保存）`;
      $('status-encoding').textContent = next.encoding || 'UTF-8';
    }
    renderTabs();
    state.previewDirty = true;
    renderCurrentTab();
    updateGutter(true);
    updateStats();
    highlightActiveFileInTree();
    updateBookmarkButton();
    renderBacklinksPanel();
    hideExternalBanner();
    hideAutocomplete();
    if (!$('find-bar').classList.contains('hidden')) {
      computeFindMatches(false);
    }
  }

  function cycleTab(offset) {
    if (state.tabs.length <= 1) return;
    const idx = state.tabs.findIndex((t) => t.id === state.activeTabId);
    if (idx < 0) return;
    const nextIdx = (idx + offset + state.tabs.length) % state.tabs.length;
    switchTab(state.tabs[nextIdx].id);
  }

  async function closeTab(id) {
    const idx = state.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const tab = state.tabs[idx];
    if (tab.content !== tab.savedContent) {
      const ok = await showDialog({
        title: '未保存的更改',
        message: `“${tab.title}” 有未保存的修改，确定要关闭并丢弃更改吗？`,
        okText: '丢弃并关闭'
      });
      if (!ok) return;
    }
    state.tabs.splice(idx, 1);
    if (state.tabs.length === 0) {
      createTab({ title: '未命名.md', content: '' });
    } else if (state.activeTabId === id) {
      const nextTab = state.tabs[Math.min(idx, state.tabs.length - 1)];
      switchTab(nextTab.id);
    } else {
      renderTabs();
    }
    persistUnsavedDrafts(true);
    persistSettings();
  }

  function renderTabs() {
    const wrap = $('tabs-container');
    wrap.innerHTML = '';
    state.tabs.forEach((tab) => {
      const isDirty = tab.content !== tab.savedContent;
      const item = document.createElement('div');
      item.className = 'tab-item' + (tab.id === state.activeTabId ? ' active' : '');
      item.title = tab.path || tab.title;

      const nameSpan = document.createElement('span');
      nameSpan.className = 'tab-name';
      nameSpan.textContent = tab.title;
      item.appendChild(nameSpan);

      if (isDirty) {
        const dot = document.createElement('span');
        dot.className = 'tab-dirty';
        dot.title = '未保存';
        item.appendChild(dot);
      }

      const closeBtn = document.createElement('button');
      closeBtn.className = 'tab-close';
      closeBtn.textContent = '×';
      closeBtn.title = '关闭标签页';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(tab.id);
      });
      item.appendChild(closeBtn);

      item.addEventListener('click', () => {
        if (state.activeTabId !== tab.id) switchTab(tab.id);
      });
      item.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          closeTab(tab.id);
        }
      });
      wrap.appendChild(item);
    });
    updateSaveButton();
  }

  function updateSaveButton() {
    const btn = $('btn-save');
    if (!btn) return;
    const active = getActiveTab();
    const isDirty = Boolean(active && active.content !== active.savedContent);
    btn.classList.toggle('primary-subtle', isDirty);
    btn.title = isDirty ? '保存更改 (Ctrl+S)' : '保存 (Ctrl+S)';
  }

  // ===== 文件读写与工作区 =====
  async function openFileByPath(filePath, silentIfMissing, options) {
    if (!filePath) return false;
    const opts = options || {};
    const existing = state.tabs.find((t) => t.path && t.path.toLowerCase() === filePath.toLowerCase());
    if (existing) {
      switchTab(existing.id);
      if (opts.line) jumpEditorToLine(opts.line);
      if (opts.heading) scrollToHeadingText(opts.heading);
      return true;
    }
    try {
      const res = await apiGet('/api/file?path=' + encodeURIComponent(filePath));
      if (!res.ok) {
        if (!silentIfMissing) toast('无法打开文件：' + (res.error || '文件不存在'), true);
        return false;
      }
      const enc = res.encoding || 'UTF-8';
      // 如果当前只有一个空白未命名标签，直接复用
      if (
        state.tabs.length === 1 &&
        !state.tabs[0].path &&
        state.tabs[0].content === ''
      ) {
        const t = state.tabs[0];
        t.title = res.name;
        t.path = res.path;
        t.dir = res.dir;
        t.content = res.content;
        t.savedContent = res.content;
        t.encoding = enc;
        t.mtime = res.mtime || '';
        switchTab(t.id);
        persistSettings();
      } else {
        createTab({
          title: res.name,
          path: res.path,
          dir: res.dir,
          content: res.content,
          encoding: enc,
          mtime: res.mtime || ''
        });
      }
      addRecentFile(res.path, res.name);
      if (opts.line) setTimeout(() => jumpEditorToLine(opts.line), 30);
      if (opts.heading) setTimeout(() => scrollToHeadingText(opts.heading), 60);
      return true;
    } catch {
      if (!silentIfMissing) toast('读取文件失败', true);
      return false;
    }
  }

  async function openFileDialog() {
    const tab = getActiveTab();
    const res = await apiPost('/api/dialog/open', {
      initialDir: (tab && tab.dir) || state.workspaceDir || state.docsDir
    });
    if (res.ok && !res.canceled && Array.isArray(res.paths)) {
      for (const p of res.paths) {
        await openFileByPath(p);
      }
    }
  }

  async function saveTab(tab, silent) {
    if (!tab || tab.saving) return;
    const ta = $('editor-textarea');
    if (tab.id === state.activeTabId) {
      tab.content = ta.value;
    }
    if (!tab.path) {
      return saveTabAs(tab);
    }
    tab.saving = true;
    const contentSnapshot = tab.content;
    try {
      const res = await apiPost('/api/file/save', {
        path: tab.path,
        content: contentSnapshot
      });
      if (res.ok) {
        tab.savedContent = contentSnapshot;
        tab.title = res.name;
        tab.dir = res.dir;
        tab.encoding = 'UTF-8';
        tab.mtime = res.mtime || tab.mtime;
        state.embedCache.delete(normalizeWinPath(tab.path).toLowerCase());
        if (tab.id === state.activeTabId) {
          $('status-path').textContent = tab.path;
          $('status-encoding').textContent = 'UTF-8';
          document.title = `${tab.title} - MarkdownY`;
          hideExternalBanner();
        }
        renderTabs();
        persistUnsavedDrafts(true);
        if (state.workspaceDir && isSubPath(tab.path, state.workspaceDir)) {
          refreshWorkspaceIndex();
        }
        if (!silent) toast('已保存：' + res.name);
        else $('status-autosave').textContent = `已自动保存 (${new Date().toLocaleTimeString()})`;
      } else {
        toast('保存失败：' + res.error, true);
      }
    } catch {
      toast('保存时发生网络错误', true);
    } finally {
      tab.saving = false;
    }
  }

  async function saveTabAs(tab) {
    if (!tab) return;
    if (tab.id === state.activeTabId) {
      tab.content = $('editor-textarea').value;
    }
    const dlg = await apiPost('/api/dialog/save', {
      defaultName: tab.title || '新建文档.md',
      initialDir: tab.dir || state.workspaceDir || state.docsDir
    });
    if (!dlg.ok || dlg.canceled || !dlg.path) return;
    tab.path = dlg.path;
    await saveTab(tab, false);
    if (tab.id === state.activeTabId) {
      $('status-path').textContent = tab.path;
    }
    addRecentFile(tab.path, tab.title);
    persistSettings();
    if (state.workspaceDir) refreshWorkspace();
  }

  async function openFolderDialog() {
    const res = await apiPost('/api/dialog/folder', {
      initialDir: state.workspaceDir || state.appRoot
    });
    if (res.ok && !res.canceled && res.path) {
      await loadWorkspace(res.path);
    }
  }

  async function loadWorkspace(dir) {
    if (!dir) return;
    const res = await apiGet('/api/tree?dir=' + encodeURIComponent(dir));
    if (!res.ok) {
      toast('无法打开文件夹', true);
      return;
    }
    state.workspaceDir = res.dir;
    state.workspaceName = res.name;
    state.workspaceItems = Array.isArray(res.items) ? res.items : [];
    state.settings.lastWorkspace = res.dir;
    persistSettings();
    $('workspace-title').textContent = res.name || res.dir;
    $('workspace-title').title = res.dir;
    renderFileTree();
    refreshWorkspaceIndex();
  }

  async function refreshWorkspace() {
    if (state.workspaceDir) {
      await loadWorkspace(state.workspaceDir);
    }
  }

  function renderFileTree() {
    const container = $('file-tree');
    const filter = ($('file-filter-input').value || '').trim().toLowerCase();
    if (!state.workspaceDir) {
      container.innerHTML =
        '<div class="empty-hint"><p>点击顶部「工作区」打开本地文件夹</p>' +
        '<button id="btn-empty-open-folder" class="btn-outline">选择文件夹</button></div>';
      const btn = $('btn-empty-open-folder');
      if (btn) btn.addEventListener('click', openFolderDialog);
      return;
    }

    container.innerHTML = '';
    const frag = document.createDocumentFragment();

    function buildNodes(items, depth) {
      if (!Array.isArray(items)) return;
      items.forEach((item) => {
        if (item.type === 'folder') {
          const matchedChildren = filter ? filterItems(item.children || [], filter) : item.children || [];
          if (filter && matchedChildren.length === 0 && !item.name.toLowerCase().includes(filter)) {
            return;
          }
          const isOpen = filter ? true : state.expandedFolders.has(item.path);
          const row = createTreeRow(item, depth, isOpen);
          frag.appendChild(row);
          if (isOpen) {
            buildNodes(matchedChildren, depth + 1);
          }
        } else {
          if (filter && !item.name.toLowerCase().includes(filter)) return;
          frag.appendChild(createTreeRow(item, depth, false));
        }
      });
    }

    buildNodes(state.workspaceItems, 0);
    if (!frag.childNodes.length) {
      container.innerHTML = '<div class="empty-hint"><p>没有匹配的 Markdown 或文本文件</p></div>';
    } else {
      container.appendChild(frag);
    }
    highlightActiveFileInTree();
  }

  function filterItems(items, kw) {
    const out = [];
    (items || []).forEach((it) => {
      if (it.type === 'folder') {
        const sub = filterItems(it.children || [], kw);
        if (sub.length || it.name.toLowerCase().includes(kw)) {
          out.push(Object.assign({}, it, { children: sub }));
        }
      } else if (it.name.toLowerCase().includes(kw)) {
        out.push(it);
      }
    });
    return out;
  }

  function remapSavedCollections(oldPath, newPath, newName, isFolder) {
    const oldNorm = normalizeWinPath(oldPath);
    const newNorm = normalizeWinPath(newPath);
    const remapList = (arr) =>
      (Array.isArray(arr) ? arr : []).map((entry) => {
        if (!entry || !entry.path) return entry;
        const pNorm = normalizeWinPath(entry.path);
        if (isFolder && isSubPath(pNorm, oldNorm)) {
          const updatedPath = newNorm + pNorm.slice(oldNorm.length);
          return { path: updatedPath, name: entry.name };
        }
        if (!isFolder && pNorm.toLowerCase() === oldNorm.toLowerCase()) {
          return { path: newPath, name: newName || entry.name };
        }
        return entry;
      });
    state.settings.bookmarks = remapList(state.settings.bookmarks);
    state.settings.recentFiles = remapList(state.settings.recentFiles);
    renderBookmarksList();
    renderRecentList();
    updateBookmarkButton();
  }

  async function promptCreateInDirectory(targetDir, dirDisplayName, isFolder) {
    if (!targetDir) {
      toast('请先打开一个文件夹工作区', true);
      return;
    }
    const name = await showDialog({
      title: isFolder ? '新建文件夹' : '新建 Markdown 文件',
      message: `将在「${dirDisplayName || targetDir}」中创建${isFolder ? '文件夹' : '文件'}：`,
      showInput: true,
      defaultValue: isFolder ? '新分类' : '新建笔记.md'
    });
    if (!name) return;
    const finalName = isFolder ? name : (name.includes('.') ? name : name + '.md');
    const res = await apiPost('/api/file/create', {
      dir: targetDir,
      name: finalName,
      isFolder: Boolean(isFolder),
      content: isFolder ? '' : `# ${finalName.replace(/\.[^.]+$/, '')}\n\n`
    });
    if (res.ok) {
      state.expandedFolders.add(targetDir);
      await refreshWorkspace();
      if (!isFolder) {
        await openFileByPath(res.path);
      }
      toast(`已创建${isFolder ? '文件夹' : ''}：` + finalName);
    } else {
      toast('创建失败：' + res.error, true);
    }
  }

  function createTreeRow(item, depth, isOpen) {
    const row = document.createElement('div');
    row.className = 'tree-row';
    row.dataset.path = item.path;
    row.style.paddingLeft = 8 + depth * 14 + 'px';

    const main = document.createElement('div');
    main.className = 'tree-row-main';
    const icon = item.type === 'folder' ? (isOpen ? '📂' : '📁') : '📄';
    main.innerHTML = `<span>${icon}</span><span class="tree-name"></span>`;
    main.querySelector('.tree-name').textContent = item.name;
    row.appendChild(main);

    const ops = document.createElement('div');
    ops.className = 'tree-row-ops';

    if (item.type === 'folder') {
      const btnAddFile = document.createElement('button');
      btnAddFile.className = 'tree-op-btn';
      btnAddFile.title = '在此文件夹新建笔记';
      btnAddFile.textContent = '+📄';
      btnAddFile.addEventListener('click', (e) => {
        e.stopPropagation();
        promptCreateInDirectory(item.path, item.name, false);
      });

      const btnAddDir = document.createElement('button');
      btnAddDir.className = 'tree-op-btn';
      btnAddDir.title = '在此文件夹新建子目录';
      btnAddDir.textContent = '+📁';
      btnAddDir.addEventListener('click', (e) => {
        e.stopPropagation();
        promptCreateInDirectory(item.path, item.name, true);
      });

      ops.appendChild(btnAddFile);
      ops.appendChild(btnAddDir);
    }

    const btnRename = document.createElement('button');
    btnRename.className = 'tree-op-btn';
    btnRename.title = '重命名';
    btnRename.textContent = '✎';
    btnRename.addEventListener('click', async (e) => {
      e.stopPropagation();
      const newName = await showDialog({
        title: '重命名',
        message: `输入新的名称（原名：${item.name}）：`,
        showInput: true,
        defaultValue: item.name
      });
      if (!newName || newName === item.name) return;
      const res = await apiPost('/api/file/rename', { oldPath: item.path, newName });
      if (res.ok) {
        if (item.type === 'folder') {
          const oldPrefix = normalizeWinPath(item.path);
          const newPrefix = normalizeWinPath(res.path);
          // 同步已展开文件夹集合
          const newExpanded = new Set();
          state.expandedFolders.forEach((p) => {
            if (isSubPath(p, oldPrefix)) {
              newExpanded.add(newPrefix + normalizeWinPath(p).slice(oldPrefix.length));
            } else {
              newExpanded.add(p);
            }
          });
          state.expandedFolders = newExpanded;
          // 同步所有位于该文件夹下的打开标签页
          state.tabs.forEach((t) => {
            if (t.path && isSubPath(t.path, oldPrefix)) {
              t.path = newPrefix + normalizeWinPath(t.path).slice(oldPrefix.length);
              t.dir = newPrefix + normalizeWinPath(t.dir).slice(oldPrefix.length);
              if (t.id === state.activeTabId) {
                $('status-path').textContent = t.path;
              }
            }
          });
          remapSavedCollections(item.path, res.path, res.name, true);
        } else {
          const openTab = state.tabs.find((t) => t.path && normalizeWinPath(t.path).toLowerCase() === normalizeWinPath(item.path).toLowerCase());
          if (openTab) {
            openTab.path = res.path;
            openTab.title = res.name;
            if (openTab.id === state.activeTabId) {
              $('status-path').textContent = openTab.path;
              document.title = `${openTab.title} - MarkdownY`;
            }
          }
          remapSavedCollections(item.path, res.path, res.name, false);
        }
        renderTabs();
        persistSettings();
        toast('已重命名为：' + res.name);
        refreshWorkspace();
      } else {
        toast('重命名失败：' + res.error, true);
      }
    });

    const btnReveal = document.createElement('button');
    btnReveal.className = 'tree-op-btn';
    btnReveal.title = '在资源管理器中显示';
    btnReveal.textContent = '↗';
    btnReveal.addEventListener('click', (e) => {
      e.stopPropagation();
      apiPost('/api/file/reveal', { path: item.path });
    });

    const btnDel = document.createElement('button');
    btnDel.className = 'tree-op-btn del';
    btnDel.title = '移至回收站';
    btnDel.textContent = '🗑';
    btnDel.addEventListener('click', async (e) => {
      e.stopPropagation();
      const ok = await showDialog({
        title: '移至回收站',
        message: `确定将 “${item.name}” 移至 Windows 回收站吗？`,
        okText: '删除'
      });
      if (!ok) return;
      const res = await apiPost('/api/file/delete', { path: item.path });
      if (res.ok) {
        state.tabs.forEach((t) => {
          if (t.path && isSubPath(t.path, item.path)) {
            t.savedContent = null;
            if (t.id === state.activeTabId) {
              $('status-path').textContent = `${t.title}（原文件已移至回收站）`;
            }
          }
        });
        renderTabs();
        toast('已移至回收站：' + item.name);
        refreshWorkspace();
      } else {
        toast('删除失败：' + res.error, true);
      }
    });

    ops.appendChild(btnRename);
    ops.appendChild(btnReveal);
    ops.appendChild(btnDel);
    row.appendChild(ops);

    row.addEventListener('click', () => {
      if (item.type === 'folder') {
        if (state.expandedFolders.has(item.path)) {
          state.expandedFolders.delete(item.path);
        } else {
          state.expandedFolders.add(item.path);
        }
        renderFileTree();
      } else {
        openFileByPath(item.path);
      }
    });

    return row;
  }

  function highlightActiveFileInTree() {
    const active = getActiveTab();
    const activePath = active && active.path ? active.path.toLowerCase() : '';
    document.querySelectorAll('#file-tree .tree-row').forEach((row) => {
      row.classList.toggle('active', activePath && row.dataset.path.toLowerCase() === activePath);
    });
  }

  // ===== 最近文件 =====
  function addRecentFile(path, name) {
    if (!path) return;
    const list = (state.settings.recentFiles || []).filter(
      (x) => x.path.toLowerCase() !== path.toLowerCase()
    );
    list.unshift({ path, name: name || path.split(/[\\/]/).pop() });
    state.settings.recentFiles = list.slice(0, 20);
    persistSettings();
    renderRecentList();
  }

  function renderRecentList() {
    const wrap = $('recent-list');
    const list = state.settings.recentFiles || [];
    if (!list.length) {
      wrap.innerHTML = '<div class="empty-hint"><p>暂无最近打开的文档</p></div>';
      return;
    }
    wrap.innerHTML = '';
    list.forEach((item) => {
      const div = document.createElement('div');
      div.className = 'recent-item';
      div.innerHTML = '<div class="recent-name"></div><div class="recent-path"></div>';
      div.querySelector('.recent-name').textContent = item.name;
      div.querySelector('.recent-path').textContent = item.path;
      div.title = item.path;
      div.addEventListener('click', () => openFileByPath(item.path));
      wrap.appendChild(div);
    });
  }

  // ===== 按需渲染判断 =====
  function isOutlinePanelVisible() {
    return state.settings.sidebarVisible && $('panel-outline').classList.contains('active');
  }

  function needRenderNow() {
    return state.settings.viewMode !== 'edit' || isOutlinePanelVisible();
  }

  // ===== Markdown 实时渲染、大纲、统计 =====
  function scheduleRender() {
    const tab = getActiveTab();
    if (!tab) return;
    if (!needRenderNow()) {
      state.previewDirty = true;
      return;
    }
    clearTimeout(state.renderTimer);
    const len = tab.content.length;
    const delay = len < 15000 ? 35 : (len < 60000 ? 90 : 160);
    state.renderTimer = setTimeout(() => {
      renderCurrentTab();
    }, delay);
  }

  function renderCurrentTab() {
    const tab = getActiveTab();
    if (!tab) return;
    state.previewDirty = false;
    const result = window.MarkdownYParser.parse(tab.content, {
      baseDir: tab.dir || state.workspaceDir || state.docsDir,
      assetToken: SESSION_TOKEN,
      codeLineNumbers: state.settings.codeLineNumbers,
      interactiveTasks: state.settings.interactiveTasks,
      enableMath: state.settings.enableMath !== false,
      enableDiagrams: state.settings.enableDiagrams !== false,
      enableWikiLinks: state.settings.enableWikiLinks !== false,
      knownNotes: state.wsIndex.knownNotes
    });

    const preview = $('preview-content');
    preview.innerHTML = result.html || '<p style="color:var(--text-muted)">开始输入 Markdown 内容…</p>';

    // 绑定代码块复制按钮
    preview.querySelectorAll('.code-copy-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const raw = decodeURIComponent(btn.dataset.code || '');
        try {
          await navigator.clipboard.writeText(raw);
          btn.textContent = '已复制 ✓';
          setTimeout(() => (btn.textContent = '复制'), 1500);
        } catch {
          toast('复制失败', true);
        }
      });
    });

    // 绑定 Mermaid 图表/源码切换
    preview.querySelectorAll('.diagram-toggle-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const card = btn.closest('.md-diagram-card');
        if (!card) return;
        const view = card.querySelector('.diagram-view');
        const src = card.querySelector('.diagram-source');
        const showingSource = !src.classList.contains('hidden');
        view.classList.toggle('hidden', !showingSource);
        src.classList.toggle('hidden', showingSource);
        btn.textContent = showingSource ? '查看源码' : '查看图表';
      });
    });

    // 绑定双向链接与嵌入卡片跳转/创建
    preview.querySelectorAll('.wiki-link').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const target = el.getAttribute('data-wiki-target') || '';
        const heading = el.getAttribute('data-wiki-heading') || '';
        openWikiTarget(target, heading);
      });
    });

    // 绑定标签点击筛选
    preview.querySelectorAll('.md-tag').forEach((el) => {
      el.addEventListener('click', () => {
        const tag = el.getAttribute('data-tag') || '';
        if (tag) filterSidebarByTag(tag);
      });
    });

    // 绑定任务清单复选框双向同步
    preview.querySelectorAll('.task-checkbox').forEach((cb) => {
      cb.addEventListener('change', () => {
        const lineNum = Number(cb.dataset.line);
        toggleTaskLine(lineNum, cb.checked);
      });
    });

    // 绑定图片灯箱放大
    preview.querySelectorAll('img.md-img').forEach((img) => {
      img.addEventListener('click', () => {
        openLightbox(img.src, img.alt);
      });
    });

    state.tocItems = result.toc || [];
    tab.outlinks = result.links || [];
    tab.tags = result.tags || [];
    renderOutline(state.tocItems);
    updateActiveOutlineByScroll();
    hydrateWikiEmbeds(preview, tab);
    if (state.settings.sidebarVisible && $('panel-links').classList.contains('active')) {
      renderBacklinksPanel();
    }
    if (state.settings.viewMode === 'read' && !$('find-bar').classList.contains('hidden')) {
      updatePreviewFindHighlights(false);
    }
  }

  function extractHeadingSection(markdownText, headingName) {
    if (!headingName) return markdownText;
    const lines = String(markdownText || '').replace(/\r\n/g, '\n').split('\n');
    const target = headingName.trim().toLowerCase();
    let startLine = -1;
    let level = 7;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (!m) continue;
      if (startLine === -1) {
        if (m[2].trim().toLowerCase() === target) {
          startLine = i;
          level = m[1].length;
        }
      } else if (m[1].length <= level) {
        return lines.slice(startLine, i).join('\n');
      }
    }
    return startLine >= 0 ? lines.slice(startLine).join('\n') : markdownText;
  }

  async function hydrateWikiEmbeds(previewEl, currentTab) {
    const cards = Array.from(previewEl.querySelectorAll('.wiki-embed:not(.is-unresolved)'));
    if (!cards.length) return;
    for (const card of cards) {
      const bodyEl = card.querySelector('.wiki-embed-body');
      if (!bodyEl) continue;
      const target = card.getAttribute('data-wiki-target') || '';
      const heading = card.getAttribute('data-wiki-heading') || '';
      const note = resolveWikiNote(target);
      if (!note || !note.path) continue;
      if (currentTab && currentTab.path && note.path.toLowerCase() === currentTab.path.toLowerCase() && !heading) {
        bodyEl.innerHTML = '<p style="color:var(--text-muted);font-size:12px;">（当前笔记自身引用）</p>';
        continue;
      }
      const cacheKey = normalizeWinPath(note.path).toLowerCase();
      let rawContent = state.embedCache.get(cacheKey);
      if (rawContent === undefined) {
        try {
          const res = await apiGet('/api/file?path=' + encodeURIComponent(note.path));
          if (res.ok && typeof res.content === 'string') {
            rawContent = res.content;
            if (state.embedCache.size > 60) state.embedCache.clear();
            state.embedCache.set(cacheKey, rawContent);
          }
        } catch {}
      }
      if (typeof rawContent !== 'string' || !card.isConnected) continue;
      let excerpt = heading ? extractHeadingSection(rawContent, heading) : rawContent;
      if (excerpt.length > 4000) excerpt = excerpt.slice(0, 4000) + '\n\n…';
      const subRes = window.MarkdownYParser.parse(excerpt, {
        baseDir: note.path.replace(/[\\/][^\\/]+$/, ''),
        assetToken: SESSION_TOKEN,
        codeLineNumbers: false,
        interactiveTasks: false,
        enableMath: state.settings.enableMath !== false,
        enableDiagrams: state.settings.enableDiagrams !== false,
        enableWikiLinks: state.settings.enableWikiLinks !== false,
        isEmbedPass: true,
        knownNotes: state.wsIndex.knownNotes
      });
      bodyEl.innerHTML = subRes.html || '';
      bodyEl.querySelectorAll('.wiki-link').forEach((el) => {
        el.addEventListener('click', (e) => {
          e.preventDefault();
          openWikiTarget(el.getAttribute('data-wiki-target') || '', el.getAttribute('data-wiki-heading') || '');
        });
      });
    }
  }

  function toggleTaskLine(lineNum, checked) {
    const ta = $('editor-textarea');
    const text = ta.value;
    const lines = text.split('\n');
    const idx = lineNum - 1;
    if (idx < 0 || idx >= lines.length) return;
    const orig = lines[idx];
    const m = orig.match(/\[([ xX])\]/);
    if (!m) return;
    let lineStart = 0;
    for (let i = 0; i < idx; i++) lineStart += lines[i].length + 1;
    const absStart = lineStart + m.index;
    const replacement = checked ? '[x]' : '[ ]';
    replaceEditorRange(ta, absStart, absStart + m[0].length, replacement);
  }

  function renderOutline(toc) {
    const list = $('outline-list');
    $('outline-count').textContent = String(toc.length);
    if (!toc.length) {
      list.innerHTML = '<div class="empty-hint"><p>当前文档暂无标题</p></div>';
      return;
    }
    list.innerHTML = '';
    toc.forEach((h) => {
      const btn = document.createElement('button');
      btn.className = `outline-item lv-${h.level}`;
      btn.dataset.line = String(h.line);
      btn.textContent = h.text;
      btn.title = h.text;
      btn.addEventListener('click', () => {
        const target = document.getElementById(h.id);
        if (target && state.settings.viewMode !== 'edit') {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        if (state.settings.viewMode !== 'read') {
          jumpEditorToLine(h.line);
        }
      });
      list.appendChild(btn);
    });
  }

  function getEditorLineHeightPx() {
    const ta = $('editor-textarea');
    const cs = getComputedStyle(ta);
    const lh = parseFloat(cs.lineHeight);
    if (!Number.isNaN(lh) && lh > 0) return lh;
    return (parseFloat(cs.fontSize) || 15) * (Number(state.settings.editorLineHeight) || 1.7);
  }

  function getEditorPaddingTopPx() {
    return parseFloat(getComputedStyle($('editor-textarea')).paddingTop) || 20;
  }

  function jumpEditorToLine(lineNum) {
    const ta = $('editor-textarea');
    const lines = ta.value.split('\n');
    let offset = 0;
    const targetIdx = Math.max(0, Math.min(lineNum - 1, lines.length - 1));
    for (let i = 0; i < targetIdx; i++) {
      offset += lines[i].length + 1;
    }
    ta.focus();
    ta.setSelectionRange(offset, offset);
    ta.scrollTop = lineToEditorScrollTop(lineNum);
    updateCursorStatus();
  }

  // ===== 自动换行感知的精确行号槽 =====
  let gutterMirror = null;
  function getGutterMirror() {
    if (!gutterMirror) {
      gutterMirror = document.createElement('div');
      gutterMirror.setAttribute('aria-hidden', 'true');
      gutterMirror.style.cssText =
        'position:fixed;top:-99999px;left:-99999px;visibility:hidden;pointer-events:none;' +
        'white-space:pre-wrap;overflow-wrap:break-word;word-wrap:break-word;box-sizing:border-box;' +
        'margin:0;border:0;padding:0;';
      document.body.appendChild(gutterMirror);
    }
    return gutterMirror;
  }

  function scheduleGutterUpdate() {
    const ta = $('editor-textarea');
    const lineCount = ta.value.split('\n').length;
    if (state.settings.wordWrap && lineCount > 2500) {
      clearTimeout(state.gutterTimer);
      state.gutterTimer = setTimeout(() => updateGutter(false), 80);
    } else {
      updateGutter(false);
    }
  }

  function updateGutter(force) {
    if (!state.settings.showLineNumbers) {
      state.lineVisualOffsets = null;
      return;
    }
    const ta = $('editor-textarea');
    const gutter = $('editor-gutter');
    const lines = ta.value.split('\n');
    const lineCount = lines.length;

    if (!state.settings.wordWrap) {
      state.lineVisualOffsets = null;
      if (force || state.lastGutterLineCount !== lineCount || state.lastGutterWrapWidth !== -1) {
        let nums = '';
        for (let i = 1; i <= lineCount; i++) {
          nums += i + (i < lineCount ? '\n' : '');
        }
        gutter.textContent = nums;
        state.lastGutterLineCount = lineCount;
        state.lastGutterWrapWidth = -1;
      }
      gutter.scrollTop = ta.scrollTop;
      return;
    }

    const cs = getComputedStyle(ta);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const contentWidth = Math.max(40, ta.clientWidth - padL - padR);
    if (ta.clientWidth === 0) return;

    const fontSig = `${cs.fontFamily}|${cs.fontSize}|${cs.lineHeight}|${cs.tabSize}`;
    state.lastGutterWrapWidth = contentWidth;
    state.lastGutterFontSig = fontSig;
    state.lastGutterLineCount = lineCount;

    const mirror = getGutterMirror();
    mirror.style.width = contentWidth + 'px';
    mirror.style.fontFamily = cs.fontFamily;
    mirror.style.fontSize = cs.fontSize;
    mirror.style.lineHeight = cs.lineHeight;
    mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.tabSize = cs.tabSize;

    // 精确测定单行高度
    mirror.textContent = 'M';
    const singleH = mirror.getBoundingClientRect().height || getEditorLineHeightPx();

    // 一次性批量插入行节点，减少重排
    const frag = document.createDocumentFragment();
    const els = new Array(lineCount);
    for (let i = 0; i < lineCount; i++) {
      const div = document.createElement('div');
      div.textContent = lines[i] === '' ? '\u200b' : lines[i];
      els[i] = div;
      frag.appendChild(div);
    }
    mirror.innerHTML = '';
    mirror.appendChild(frag);

    const offsets = new Array(lineCount + 1);
    let visualCursor = 0;
    const parts = new Array(lineCount);
    for (let i = 0; i < lineCount; i++) {
      offsets[i] = visualCursor;
      const h = els[i].getBoundingClientRect().height;
      const wraps = Math.max(1, Math.round(h / singleH));
      parts[i] = i + 1 + (wraps > 1 ? '\n'.repeat(wraps - 1) : '');
      visualCursor += wraps;
    }
    offsets[lineCount] = visualCursor;
    state.lineVisualOffsets = offsets;
    gutter.textContent = parts.join('\n');
    gutter.scrollTop = ta.scrollTop;
  }

  // ===== 基于 data-line 的精确双向同步滚动 =====
  function getCurrentEditorLine() {
    const ta = $('editor-textarea');
    const lh = getEditorLineHeightPx();
    const padTop = getEditorPaddingTopPx();
    const visualTop = Math.max(0, ta.scrollTop - padTop * 0.2) / lh;
    const offsets = state.lineVisualOffsets;

    if (!offsets || offsets.length < 2) {
      const totalLines = ta.value.split('\n').length;
      return Math.max(1, Math.min(totalLines, visualTop + 1));
    }

    // 二分查找当前视觉行对应的浮点逻辑行号
    let lo = 0;
    let hi = offsets.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid] <= visualTop) lo = mid;
      else hi = mid - 1;
    }
    const span = Math.max(1, offsets[lo + 1] - offsets[lo]);
    const frac = Math.max(0, Math.min(1, (visualTop - offsets[lo]) / span));
    return lo + 1 + frac;
  }

  function lineToEditorScrollTop(lineNum) {
    const ta = $('editor-textarea');
    const lh = getEditorLineHeightPx();
    const offsets = state.lineVisualOffsets;
    const maxScroll = Math.max(0, ta.scrollHeight - ta.clientHeight);
    if (!offsets || offsets.length < 2) {
      return Math.max(0, Math.min(maxScroll, (lineNum - 1) * lh));
    }
    const idx = Math.max(0, Math.min(offsets.length - 2, Math.floor(lineNum) - 1));
    const frac = Math.max(0, Math.min(1, lineNum - (idx + 1)));
    const visualRow = offsets[idx] + frac * Math.max(1, offsets[idx + 1] - offsets[idx]);
    return Math.max(0, Math.min(maxScroll, visualRow * lh));
  }

  function getPreviewAnchors() {
    const pv = $('preview-pane');
    const pvTop = pv.getBoundingClientRect().top;
    const nodes = $('preview-content').querySelectorAll('[data-line]');
    const anchors = [];
    let lastLine = -1;
    nodes.forEach((el) => {
      // 跳过隐藏或内联祖先重复行
      const line = Number(el.getAttribute('data-line'));
      if (!line || line < lastLine) return;
      const top = el.getBoundingClientRect().top - pvTop + pv.scrollTop;
      if (anchors.length && line === lastLine) return;
      anchors.push({ line, top });
      lastLine = line;
    });
    return anchors;
  }

  function syncEditorToPreview() {
    const ta = $('editor-textarea');
    const pv = $('preview-pane');
    const maxEd = Math.max(0, ta.scrollHeight - ta.clientHeight);
    const maxPv = Math.max(0, pv.scrollHeight - pv.clientHeight);
    if (maxEd === 0 || maxPv === 0) return;

    if (ta.scrollTop >= maxEd - 2) {
      pv.scrollTop = maxPv;
      return;
    }
    if (ta.scrollTop <= 2) {
      pv.scrollTop = 0;
      return;
    }

    const anchors = getPreviewAnchors();
    if (anchors.length < 2) {
      pv.scrollTop = (ta.scrollTop / maxEd) * maxPv;
      return;
    }

    const curLine = getCurrentEditorLine();
    if (curLine <= anchors[0].line) {
      const ratio = curLine / Math.max(1, anchors[0].line);
      pv.scrollTop = Math.max(0, anchors[0].top * ratio);
      return;
    }
    const last = anchors[anchors.length - 1];
    if (curLine >= last.line) {
      const totalLines = Math.max(last.line + 1, ta.value.split('\n').length);
      const ratio = Math.min(1, (curLine - last.line) / Math.max(1, totalLines - last.line));
      pv.scrollTop = last.top + ratio * (maxPv - last.top);
      return;
    }
    for (let i = 0; i < anchors.length - 1; i++) {
      const a = anchors[i];
      const b = anchors[i + 1];
      if (curLine >= a.line && curLine <= b.line) {
        const t = (curLine - a.line) / Math.max(1, b.line - a.line);
        pv.scrollTop = Math.max(0, Math.min(maxPv, a.top + t * (b.top - a.top)));
        return;
      }
    }
  }

  function syncPreviewToEditor() {
    const ta = $('editor-textarea');
    const pv = $('preview-pane');
    const maxEd = Math.max(0, ta.scrollHeight - ta.clientHeight);
    const maxPv = Math.max(0, pv.scrollHeight - pv.clientHeight);
    if (maxEd === 0 || maxPv === 0) return;

    if (pv.scrollTop >= maxPv - 2) {
      ta.scrollTop = maxEd;
      return;
    }
    if (pv.scrollTop <= 2) {
      ta.scrollTop = 0;
      return;
    }

    const anchors = getPreviewAnchors();
    if (anchors.length < 2) {
      ta.scrollTop = (pv.scrollTop / maxPv) * maxEd;
      return;
    }

    const pvTop = pv.scrollTop;
    let targetLine = 1;
    if (pvTop <= anchors[0].top) {
      const ratio = pvTop / Math.max(1, anchors[0].top);
      targetLine = 1 + ratio * (anchors[0].line - 1);
    } else if (pvTop >= anchors[anchors.length - 1].top) {
      const last = anchors[anchors.length - 1];
      const totalLines = Math.max(last.line + 1, ta.value.split('\n').length);
      const ratio = Math.min(1, (pvTop - last.top) / Math.max(1, maxPv - last.top));
      targetLine = last.line + ratio * (totalLines - last.line);
    } else {
      for (let i = 0; i < anchors.length - 1; i++) {
        const a = anchors[i];
        const b = anchors[i + 1];
        if (pvTop >= a.top && pvTop <= b.top) {
          const t = (pvTop - a.top) / Math.max(1, b.top - a.top);
          targetLine = a.line + t * (b.line - a.line);
          break;
        }
      }
    }
    ta.scrollTop = lineToEditorScrollTop(targetLine);
  }

  function updateActiveOutlineByScroll() {
    if (!state.tocItems.length) return;
    const curLine = state.settings.viewMode === 'read'
      ? (() => {
          const anchors = getPreviewAnchors();
          const pvTop = $('preview-pane').scrollTop + 24;
          let ln = 1;
          for (let i = 0; i < anchors.length; i++) {
            if (anchors[i].top <= pvTop) ln = anchors[i].line;
            else break;
          }
          return ln;
        })()
      : getCurrentEditorLine();

    let activeLine = -1;
    for (let i = 0; i < state.tocItems.length; i++) {
      if (state.tocItems[i].line <= curLine + 0.5) activeLine = state.tocItems[i].line;
      else break;
    }
    if (activeLine === -1 && state.tocItems.length) activeLine = state.tocItems[0].line;
    document.querySelectorAll('#outline-list .outline-item').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.line) === activeLine);
    });
  }

  function updateStats() {
    const text = $('editor-textarea').value;
    const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
    const enWords = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
    const totalWords = cjk + enWords;
    const mins = Math.max(1, Math.ceil(totalWords / 300));
    $('status-words').textContent = `${totalWords} 字 · ${text.length} 字符`;
    $('status-readtime').textContent = `约 ${mins} 分钟`;
    updateCursorStatus();
  }

  function updateCursorStatus() {
    const ta = $('editor-textarea');
    const pos = ta.selectionStart || 0;
    const before = ta.value.slice(0, pos);
    const lines = before.split('\n');
    const row = lines.length;
    const col = lines[lines.length - 1].length + 1;
    $('status-cursor').textContent = `行 ${row}, 列 ${col}`;
  }

  function onEditorInput() {
    if (state.suppressInput) return;
    const tab = getActiveTab();
    if (!tab) return;
    tab.content = $('editor-textarea').value;
    renderTabs();
    scheduleGutterUpdate();
    updateStats();
    scheduleRender();
    maybeCenterTypewriter();
    checkAutocompleteTrigger();
    if (!tab.path) persistUnsavedDrafts(false);
  }

  // ===== 编辑器格式化插入（智能 Toggle + 全部保留 Ctrl+Z 撤销栈） =====
  function hasOuterWrap(val, start, end, prefix, suffix) {
    if (start < prefix.length || end + suffix.length > val.length) return false;
    if (val.slice(start - prefix.length, start) !== prefix) return false;
    if (val.slice(end, end + suffix.length) !== suffix) return false;
    // 区分斜体 * 与粗体 **：当检测单星号时，若外侧恰好是双星号而非三星号，则不算已斜体
    if (prefix === '*' && suffix === '*') {
      const before2 = start >= 2 ? val.slice(start - 2, start) : '';
      const before3 = start >= 3 ? val.slice(start - 3, start) : '';
      const after2 = val.slice(end, end + 2);
      const after3 = val.slice(end, end + 3);
      if (before2 === '**' && before3 !== '***' && after2 === '**' && after3 !== '***') {
        return false;
      }
    }
    return true;
  }

  function hasInnerWrap(selected, prefix, suffix) {
    if (selected.length < prefix.length + suffix.length) return false;
    if (!selected.startsWith(prefix) || !selected.endsWith(suffix)) return false;
    if (prefix === '*' && suffix === '*') {
      if (selected.startsWith('**') && !selected.startsWith('***') && selected.endsWith('**') && !selected.endsWith('***')) {
        return false;
      }
    }
    return true;
  }

  function wrapSelection(prefix, suffix, placeholder) {
    const ta = $('editor-textarea');
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const rawSel = ta.value.slice(start, end);

    if (rawSel && hasInnerWrap(rawSel, prefix, suffix)) {
      const unwrapped = rawSel.slice(prefix.length, rawSel.length - suffix.length);
      replaceEditorRange(ta, start, end, unwrapped);
      ta.setSelectionRange(start, start + unwrapped.length);
      ta.focus();
      return;
    }

    if (hasOuterWrap(ta.value, start, end, prefix, suffix)) {
      replaceEditorRange(ta, start - prefix.length, end + suffix.length, rawSel);
      ta.setSelectionRange(start - prefix.length, start - prefix.length + rawSel.length);
      ta.focus();
      return;
    }

    const selected = rawSel || placeholder || '';
    const replacement = prefix + selected + suffix;
    replaceEditorRange(ta, start, end, replacement);
    const innerStart = start + prefix.length;
    ta.setSelectionRange(innerStart, innerStart + selected.length);
    ta.focus();
  }

  function toggleHeadingLine(level) {
    const ta = $('editor-textarea');
    const start = ta.selectionStart;
    const lineStart = ta.value.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = ta.value.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = ta.value.length;
    const lineText = ta.value.slice(lineStart, lineEnd);
    const targetPrefix = '#'.repeat(level) + ' ';
    const hm = lineText.match(/^(#{1,6})\s+/);
    if (hm) {
      if (hm[1].length === level) {
        replaceEditorRange(ta, lineStart, lineStart + hm[0].length, '');
      } else {
        replaceEditorRange(ta, lineStart, lineStart + hm[0].length, targetPrefix);
      }
    } else {
      replaceEditorRange(ta, lineStart, lineStart, targetPrefix);
    }
    ta.focus();
  }

  function togglePrefixLine(prefix, replacePattern) {
    const ta = $('editor-textarea');
    const start = ta.selectionStart;
    const lineStart = ta.value.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = ta.value.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = ta.value.length;
    const lineText = ta.value.slice(lineStart, lineEnd);
    if (lineText.startsWith(prefix)) {
      replaceEditorRange(ta, lineStart, lineStart + prefix.length, '');
    } else if (replacePattern && replacePattern.test(lineText)) {
      const m = lineText.match(replacePattern);
      replaceEditorRange(ta, lineStart, lineStart + m[0].length, prefix);
    } else {
      replaceEditorRange(ta, lineStart, lineStart, prefix);
    }
    ta.focus();
  }

  function insertText(text) {
    const ta = $('editor-textarea');
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    replaceEditorRange(ta, start, end, text);
    ta.focus();
  }

  async function handleFormatAction(action) {
    switch (action) {
      case 'h1': toggleHeadingLine(1); break;
      case 'h2': toggleHeadingLine(2); break;
      case 'h3': toggleHeadingLine(3); break;
      case 'bold': wrapSelection('**', '**', '粗体文字'); break;
      case 'italic': wrapSelection('*', '*', '斜体文字'); break;
      case 'strike': wrapSelection('~~', '~~', '删除文字'); break;
      case 'highlight': wrapSelection('==', '==', '高亮重点'); break;
      case 'inline-code': wrapSelection('`', '`', 'code'); break;
      case 'ul': togglePrefixLine('- ', /^(?:- \[[ xX]\] |[-*+] |\d+\. )/); break;
      case 'ol': togglePrefixLine('1. ', /^(?:- \[[ xX]\] |[-*+] |\d+\. )/); break;
      case 'task': togglePrefixLine('- [ ] ', /^(?:- \[[ xX]\] |[-*+] |\d+\. )/); break;
      case 'quote': togglePrefixLine('> '); break;
      case 'callout':
        insertText('\n> [!TIP] 提示\n> 在这里写下你的提示内容。\n');
        break;
      case 'link':
        wrapSelection('[', '](https://example.com)', '链接描述');
        break;
      case 'wikilink':
        wrapSelection('[[', ']]', '笔记名称');
        break;
      case 'hr':
        insertText('\n---\n');
        break;
      case 'toc':
        insertText('\n[TOC]\n');
        break;
      case 'math':
        wrapSelection('\n$$\n', '\n$$\n', 'E = mc^2');
        break;
      case 'diagram':
        insertText('\n```mermaid\nflowchart LR\n  A[开始] --> B{判断}\n  B -->|是| C[执行]\n  B -->|否| D[结束]\n```\n');
        break;
      case 'table':
        openTableModal();
        break;
      case 'format-tables':
        formatAllTablesInEditor();
        break;
      case 'image': {
        const tab = getActiveTab();
        const baseDir = (tab && tab.dir) || state.workspaceDir || state.docsDir;
        const dlg = await apiPost('/api/dialog/image', { initialDir: baseDir });
        if (dlg.ok && !dlg.canceled && dlg.path) {
          const name = dlg.path.split(/[\\/]/).pop();
          const rel = getRelativeImagePath(dlg.path, baseDir);
          const rawTarget = rel || dlg.path.replace(/\\/g, '/');
          const safeTarget = /\s/.test(rawTarget) ? `<${rawTarget}>` : rawTarget;
          insertText(`![${name}](${safeTarget})`);
        }
        break;
      }
    }
  }

  // ===== 知识库索引、双链、标签与全工作区搜索 =====
  function normNoteKey(s) {
    return String(s || '').trim().toLowerCase().replace(/\\/g, '/').replace(/\.(?:md|markdown|mdown|mkd|txt)$/i, '');
  }

  function getTodayStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function getTimeStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  async function refreshWorkspaceIndex() {
    if (!state.workspaceDir) return;
    try {
      const res = await apiGet('/api/workspace/index?dir=' + encodeURIComponent(state.workspaceDir));
      if (!res.ok || !Array.isArray(res.files)) return;
      const noteByStem = new Map();
      const noteByRel = new Map();
      const knownNotes = new Set();
      const tagMap = new Map();
      const backlinks = new Map();

      res.files.forEach((f) => {
        const stemKey = normNoteKey(f.stem);
        const relKey = normNoteKey(f.relPath);
        if (stemKey && !noteByStem.has(stemKey)) noteByStem.set(stemKey, f);
        if (relKey) noteByRel.set(relKey, f);
        if (stemKey) knownNotes.add(stemKey);
        if (relKey) knownNotes.add(relKey);
        (f.tags || []).forEach((tag) => {
          if (!tagMap.has(tag)) tagMap.set(tag, []);
          tagMap.get(tag).push(f);
        });
      });

      res.files.forEach((f) => {
        (f.wikiLinks || []).forEach((wl) => {
          const targetKey = normNoteKey(wl.target);
          if (!targetKey) return;
          const resolved = noteByRel.get(targetKey) || noteByStem.get(targetKey);
          const blKey = resolved ? resolved.path.toLowerCase() : ('missing::' + targetKey);
          if (!backlinks.has(blKey)) backlinks.set(blKey, []);
          backlinks.get(blKey).push({
            sourceFile: f,
            line: wl.line || 1,
            snippet: wl.snippet || ''
          });
        });
      });

      state.wsIndex = { files: res.files, noteByStem, noteByRel, knownNotes, backlinks, tagMap };
      renderBacklinksPanel();
      renderTagsPanel();
      if (state.graphInstance && !$('graph-modal').classList.contains('hidden')) {
        refreshGraphView();
      }
      if (state.settings.enableWikiLinks !== false && state.settings.viewMode !== 'edit') {
        renderCurrentTab();
      }
    } catch {
      // 索引失败不影响正常编辑
    }
  }

  function resolveWikiNote(target) {
    const key = normNoteKey(target);
    if (!key) return null;
    return state.wsIndex.noteByRel.get(key) || state.wsIndex.noteByStem.get(key) || null;
  }

  function scrollToHeadingText(headingText) {
    if (!headingText) return;
    const norm = String(headingText).trim().toLowerCase();
    const hit = state.tocItems.find((h) => h.text.trim().toLowerCase() === norm || h.id.toLowerCase() === norm);
    if (hit) {
      const el = document.getElementById(hit.id);
      if (el && state.settings.viewMode !== 'edit') el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (state.settings.viewMode !== 'read') jumpEditorToLine(hit.line);
    }
  }

  async function openWikiTarget(target, heading) {
    if (!target) {
      if (heading) scrollToHeadingText(heading);
      return;
    }
    const found = resolveWikiNote(target);
    if (found) {
      await openFileByPath(found.path, false, { heading });
      return;
    }
    if (!state.workspaceDir) {
      toast(`未找到笔记 “${target}”，请先打开工作区文件夹`, true);
      return;
    }
    const ok = await showDialog({
      title: '创建新笔记',
      message: `工作区中尚不存在 “${target}”，是否在当前工作区创建并打开 “${target}.md”？`,
      okText: '创建并打开'
    });
    if (!ok) return;
    const safeName = target.replace(/[\\/:*?"<>|]/g, '_');
    const finalName = /\.[a-z0-9]+$/i.test(safeName) ? safeName : safeName + '.md';
    const res = await apiPost('/api/file/create', {
      dir: state.workspaceDir,
      name: finalName,
      isFolder: false,
      content: `# ${target}\n\n`
    });
    if (res.ok) {
      await refreshWorkspace();
      await openFileByPath(res.path);
      toast('已创建笔记：' + finalName);
    } else {
      toast('创建失败：' + res.error, true);
    }
  }

  function renderBacklinksPanel() {
    const blWrap = $('backlinks-list');
    const olWrap = $('outlinks-list');
    if (!blWrap || !olWrap) return;
    const tab = getActiveTab();
    if (!tab) return;

    const blKey = tab.path ? tab.path.toLowerCase() : ('missing::' + normNoteKey(tab.title));
    const bls = state.wsIndex.backlinks.get(blKey) || [];
    $('backlinks-count').textContent = String(bls.length);
    if (!bls.length) {
      blWrap.innerHTML = '<div class="empty-hint compact"><p>暂无反向链接</p></div>';
    } else {
      blWrap.innerHTML = '';
      bls.forEach((b) => {
        const card = document.createElement('div');
        card.className = 'link-card';
        card.innerHTML = '<div class="link-card-title"><span></span><span class="badge-muted"></span></div><div class="link-card-snip"></div>';
        card.querySelector('.link-card-title span').textContent = b.sourceFile.stem || b.sourceFile.name;
        card.querySelector('.badge-muted').textContent = 'L' + b.line;
        card.querySelector('.link-card-snip').textContent = b.snippet;
        card.title = b.sourceFile.path;
        card.addEventListener('click', () => openFileByPath(b.sourceFile.path, false, { line: b.line }));
        blWrap.appendChild(card);
      });
    }

    let outlinks = Array.isArray(tab.outlinks) ? tab.outlinks : null;
    if (!outlinks) {
      const parsed = window.MarkdownYParser.parse(tab.content, {
        enableMath: false,
        enableDiagrams: false,
        enableWikiLinks: true,
        knownNotes: state.wsIndex.knownNotes
      });
      outlinks = parsed.links || [];
      tab.outlinks = outlinks;
    }
    $('outlinks-count').textContent = String(outlinks.length);
    if (!outlinks.length) {
      olWrap.innerHTML = '<div class="empty-hint compact"><p>当前文档暂无出链</p></div>';
    } else {
      olWrap.innerHTML = '';
      outlinks.forEach((target) => {
        const resolved = resolveWikiNote(target);
        const card = document.createElement('div');
        card.className = 'link-card';
        const title = document.createElement('div');
        title.className = 'link-card-title' + (resolved ? '' : ' missing');
        title.innerHTML = '<span></span><span class="badge-muted"></span>';
        title.querySelector('span').textContent = target;
        title.querySelector('.badge-muted').textContent = resolved ? '打开' : '未创建';
        card.appendChild(title);
        card.addEventListener('click', () => openWikiTarget(target, ''));
        olWrap.appendChild(card);
      });
    }
  }

  function renderTagsPanel() {
    const cloud = $('tags-cloud');
    const filesWrap = $('tag-files-list');
    const clearBtn = $('btn-clear-tag-filter');
    if (!cloud || !filesWrap) return;

    const entries = Array.from(state.wsIndex.tagMap.entries()).sort((a, b) => b[1].length - a[1].length);
    if (!entries.length) {
      cloud.innerHTML = '<div class="empty-hint compact"><p>工作区暂无标签</p></div>';
      filesWrap.innerHTML = '';
      clearBtn.classList.add('hidden');
      return;
    }
    cloud.innerHTML = '';
    entries.forEach(([tag, files]) => {
      const btn = document.createElement('button');
      btn.className = 'tag-chip' + (state.selectedTag === tag ? ' active' : '');
      btn.innerHTML = `<span>#${escHtml(tag)}</span><span class="tag-chip-cnt">${files.length}</span>`;
      btn.addEventListener('click', () => {
        state.selectedTag = state.selectedTag === tag ? '' : tag;
        renderTagsPanel();
      });
      cloud.appendChild(btn);
    });

    if (!state.selectedTag || !state.wsIndex.tagMap.has(state.selectedTag)) {
      clearBtn.classList.add('hidden');
      filesWrap.innerHTML = '<div class="empty-hint compact"><p>点击上方标签筛选文档</p></div>';
      return;
    }
    clearBtn.classList.remove('hidden');
    const matched = state.wsIndex.tagMap.get(state.selectedTag) || [];
    filesWrap.innerHTML = '';
    matched.forEach((f) => {
      const div = document.createElement('div');
      div.className = 'recent-item';
      div.innerHTML = '<div class="recent-name"></div><div class="recent-path"></div>';
      div.querySelector('.recent-name').textContent = f.stem || f.name;
      div.querySelector('.recent-path').textContent = f.relPath;
      div.addEventListener('click', () => openFileByPath(f.path));
      filesWrap.appendChild(div);
    });
  }

  function activateSidebarPanel(panelName) {
    if (!state.settings.sidebarVisible) {
      updateSetting('sidebarVisible', true);
    }
    document.querySelectorAll('.sb-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.panel === panelName);
    });
    document.querySelectorAll('.sb-panel').forEach((p) => {
      p.classList.toggle('active', p.id === 'panel-' + panelName);
    });
    if (panelName === 'outline' && state.previewDirty) renderCurrentTab();
    if (panelName === 'links') renderBacklinksPanel();
    if (panelName === 'tags') renderTagsPanel();
  }

  function filterSidebarByTag(tag) {
    state.selectedTag = tag;
    activateSidebarPanel('tags');
  }

  async function runWorkspaceSearch() {
    const query = ($('ws-search-input').value || '').trim();
    const wrap = $('ws-search-results');
    const cnt = $('ws-search-count');
    if (!state.workspaceDir) {
      wrap.innerHTML = '<div class="empty-hint"><p>请先打开工作区文件夹</p></div>';
      cnt.textContent = '0';
      return;
    }
    if (!query) {
      wrap.innerHTML = '<div class="empty-hint"><p>输入关键词搜索工作区内的全部文档</p></div>';
      cnt.textContent = '0';
      return;
    }
    try {
      const res = await apiPost('/api/workspace/search', {
        dir: state.workspaceDir,
        query,
        caseSensitive: state.wsSearchCase,
        regex: state.wsSearchRegex,
        maxResults: 200
      });
      if (!res.ok) {
        wrap.innerHTML = `<div class="empty-hint"><p>${escHtml(res.error || '搜索出错')}</p></div>`;
        cnt.textContent = '0';
        return;
      }
      cnt.textContent = String(res.totalMatches || 0);
      const groups = Array.isArray(res.results) ? res.results : [];
      if (!groups.length) {
        wrap.innerHTML = '<div class="empty-hint"><p>未找到匹配结果</p></div>';
        return;
      }
      wrap.innerHTML = '';
      let hiRe = null;
      try {
        hiRe = state.wsSearchRegex
          ? new RegExp(query, state.wsSearchCase ? 'g' : 'gi')
          : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), state.wsSearchCase ? 'g' : 'gi');
      } catch {}

      groups.forEach((g) => {
        const grp = document.createElement('div');
        grp.className = 'search-file-group';
        const head = document.createElement('div');
        head.className = 'search-file-head';
        head.innerHTML = `<span></span><span class="badge-muted">${g.matches.length}</span>`;
        head.querySelector('span').textContent = g.relPath || g.name;
        grp.appendChild(head);
        g.matches.forEach((m) => {
          const btn = document.createElement('button');
          btn.className = 'search-hit';
          let excerptHtml = escHtml(m.text);
          if (hiRe) {
            hiRe.lastIndex = 0;
            excerptHtml = escHtml(m.text).replace(hiRe, (seg) => `<mark>${seg}</mark>`);
          }
          btn.innerHTML = `<span class="search-hit-ln">L${m.line}</span>${excerptHtml}`;
          btn.title = m.text;
          btn.addEventListener('click', () => openFileByPath(g.path, false, { line: m.line }));
          grp.appendChild(btn);
        });
        wrap.appendChild(grp);
      });
    } catch {
      wrap.innerHTML = '<div class="empty-hint"><p>搜索请求失败</p></div>';
    }
  }

  // ===== 书签收藏 =====
  function updateBookmarkButton() {
    const btn = $('btn-bookmark');
    if (!btn) return;
    const tab = getActiveTab();
    const list = state.settings.bookmarks || [];
    const active = tab && tab.path && list.some((b) => b.path.toLowerCase() === tab.path.toLowerCase());
    btn.classList.toggle('is-bookmarked', Boolean(active));
    btn.textContent = active ? '★' : '☆';
  }

  function toggleBookmark() {
    const tab = getActiveTab();
    if (!tab || !tab.path) {
      toast('请先保存文档后再添加收藏', true);
      return;
    }
    const list = Array.isArray(state.settings.bookmarks) ? state.settings.bookmarks.slice() : [];
    const idx = list.findIndex((b) => b.path.toLowerCase() === tab.path.toLowerCase());
    if (idx >= 0) {
      list.splice(idx, 1);
      toast('已取消收藏：' + tab.title);
    } else {
      list.unshift({ path: tab.path, name: tab.title });
      toast('已加入收藏：' + tab.title);
    }
    state.settings.bookmarks = list;
    persistSettings();
    updateBookmarkButton();
    renderBookmarksList();
  }

  function renderBookmarksList() {
    const wrap = $('bookmarks-list');
    if (!wrap) return;
    const list = state.settings.bookmarks || [];
    $('bookmarks-count').textContent = String(list.length);
    if (!list.length) {
      wrap.innerHTML = '<div class="empty-hint compact"><p>点击右上角 ☆ 收藏当前文档</p></div>';
      return;
    }
    wrap.innerHTML = '';
    list.forEach((b) => {
      const div = document.createElement('div');
      div.className = 'recent-item';
      div.innerHTML = '<div class="recent-name"></div><div class="recent-path"></div>';
      div.querySelector('.recent-name').textContent = '★ ' + b.name;
      div.querySelector('.recent-path').textContent = b.path;
      div.addEventListener('click', () => openFileByPath(b.path));
      wrap.appendChild(div);
    });
  }

  // ===== 每日笔记与中文模板库 =====
  const TEMPLATES = {
    daily: {
      name: '每日复盘',
      content: '---\ntitle: {{date}} 每日复盘\ntags: [日记, 复盘]\n---\n\n# {{date}} 每日记录\n\n## 今日重点\n- [ ] \n- [ ] \n\n## 工作与学习进展\n\n## 问题与反思\n\n## 明日计划\n- [ ] \n'
    },
    meeting: {
      name: '会议纪要',
      content: '---\ntitle: {{title}}\ndate: {{date}}\ntags: [会议纪要]\n---\n\n# 会议纪要：{{title}}\n\n- **时间**：{{date}} {{time}}\n- **参会人**：\n- **主持人**：\n\n## 议题与讨论\n1. \n\n## 决议事项\n> [!IMPORTANT] 关键结论\n> \n\n## 行动项\n- [ ] 负责人： | 事项： | 截止：\n'
    },
    reading: {
      name: '读书笔记',
      content: '---\ntitle: {{title}}\ndate: {{date}}\ntags: [读书笔记]\n---\n\n# 《{{title}}》读书笔记\n\n- **作者**：\n- **评分**：⭐⭐⭐⭐⭐\n- **关联笔记**：[[]]\n\n## 核心观点\n1. \n\n## 精彩摘录\n> \n\n## 个人思考与行动\n- \n'
    },
    tech: {
      name: '技术方案',
      content: '---\ntitle: {{title}}\ndate: {{date}}\ntags: [技术方案]\n---\n\n# {{title}}\n\n[TOC]\n\n## 一、背景与目标\n\n## 二、架构设计\n\n```mermaid\nflowchart LR\n  A[客户端] --> B[服务端]\n  B --> C[(存储)]\n```\n\n## 三、关键细节与权衡\n\n## 四、测试与上线计划\n- [ ] 单元测试\n- [ ] 集成验证\n'
    },
    weekly: {
      name: '项目周报',
      content: '---\ntitle: 项目周报 {{date}}\ntags: [周报]\n---\n\n# 项目周报（{{date}}）\n\n## 本周完成\n- [x] \n\n## 进行中\n- [ ] \n\n## 风险与阻塞\n> [!WARNING] 待协调事项\n> \n\n## 下周计划\n1. \n'
    }
  };

  function fillTemplate(tplKey, title) {
    const tpl = TEMPLATES[tplKey];
    if (!tpl) return '';
    return tpl.content
      .replace(/\{\{date\}\}/g, getTodayStr())
      .replace(/\{\{time\}\}/g, getTimeStr())
      .replace(/\{\{title\}\}/g, title || '未命名');
  }

  async function openDailyNote() {
    const baseDir = state.workspaceDir || state.docsDir;
    if (!baseDir) {
      toast('请先打开工作区文件夹', true);
      return;
    }
    const dailyDir = baseDir.replace(/[\\/]+$/, '') + '\\daily';
    const fileName = getTodayStr() + '.md';
    const fullPath = dailyDir + '\\' + fileName;

    const ok = await openFileByPath(fullPath, true);
    if (ok) return;

    const content = fillTemplate('daily', fileName.replace(/\.md$/, ''));
    const saveRes = await apiPost('/api/file/save', { path: fullPath, content });
    if (saveRes.ok) {
      await refreshWorkspace();
      await openFileByPath(saveRes.path);
      toast('已创建今日笔记：' + fileName);
    } else {
      toast('创建每日笔记失败：' + (saveRes.error || ''), true);
    }
  }

  // ===== 表格创建器与一键表格美化 =====
  function openTableModal() {
    $('table-modal').classList.remove('hidden');
    setTimeout(() => $('table-rows-input').focus(), 20);
  }

  function closeTableModal() {
    $('table-modal').classList.add('hidden');
  }

  function insertGeneratedTable() {
    const rows = Math.max(1, Math.min(30, parseInt($('table-rows-input').value, 10) || 3));
    const cols = Math.max(1, Math.min(12, parseInt($('table-cols-input').value, 10) || 3));
    const header = '| ' + Array.from({ length: cols }, (_, i) => `列 ${i + 1}`).join(' | ') + ' |';
    const sep = '| ' + Array.from({ length: cols }, () => '---').join(' | ') + ' |';
    const body = Array.from({ length: rows }, (_, r) =>
      '| ' + Array.from({ length: cols }, (_, c) => `R${r + 1}C${c + 1}`).join(' | ') + ' |'
    ).join('\n');
    closeTableModal();
    insertText(`\n${header}\n${sep}\n${body}\n`);
  }

  function displayWidth(str) {
    let w = 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      w += s.charCodeAt(i) > 127 ? 2 : 1;
    }
    return w;
  }

  function padRightDisplay(str, targetW) {
    const diff = Math.max(0, targetW - displayWidth(str));
    return str + ' '.repeat(diff);
  }

  function splitSimpleTableRow(line) {
    let t = line.trim();
    if (t.startsWith('|')) t = t.slice(1);
    if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
    const out = [];
    let cur = '';
    for (let i = 0; i < t.length; i++) {
      if (t[i] === '\\' && t[i + 1] === '|') {
        cur += '\\|';
        i++;
      } else if (t[i] === '|') {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += t[i];
      }
    }
    out.push(cur.trim());
    return out;
  }

  function formatAllTablesInEditor() {
    const ta = $('editor-textarea');
    const lines = ta.value.split('\n');
    const out = [];
    let formattedCount = 0;
    let i = 0;
    let inFence = false;

    while (i < lines.length) {
      if (/^\s*(?:```|~~~)/.test(lines[i])) {
        inFence = !inFence;
        out.push(lines[i++]);
        continue;
      }
      if (
        !inFence &&
        i + 1 < lines.length &&
        lines[i].includes('|') &&
        lines[i + 1].includes('-') &&
        splitSimpleTableRow(lines[i + 1]).every((c) => /^:?-{3,}:?$/.test(c))
      ) {
        const block = [];
        while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
          block.push(splitSimpleTableRow(lines[i]));
          i++;
        }
        const cols = block.reduce((mx, r) => Math.max(mx, r.length), 0);
        const aligns = Array.from({ length: cols }, (_, c) => {
          const cell = (block[1] && block[1][c]) || '---';
          const l = cell.startsWith(':');
          const r = cell.endsWith(':');
          return l && r ? 'center' : (r ? 'right' : (l ? 'left' : 'none'));
        });
        const widths = Array.from({ length: cols }, (_, c) => {
          let w = 3;
          block.forEach((row, rIdx) => {
            if (rIdx === 1) return;
            w = Math.max(w, displayWidth(row[c] || ''));
          });
          return w;
        });
        block.forEach((row, rIdx) => {
          const cells = Array.from({ length: cols }, (_, c) => {
            if (rIdx === 1) {
              const al = aligns[c];
              if (al === 'center') return ':' + '-'.repeat(Math.max(3, widths[c] - 2)) + ':';
              if (al === 'right') return '-'.repeat(Math.max(3, widths[c] - 1)) + ':';
              if (al === 'left') return ':' + '-'.repeat(Math.max(3, widths[c] - 1));
              return '-'.repeat(Math.max(3, widths[c]));
            }
            return padRightDisplay(row[c] || '', widths[c]);
          });
          out.push('| ' + cells.join(' | ') + ' |');
        });
        formattedCount++;
        continue;
      }
      out.push(lines[i++]);
    }

    if (!formattedCount) {
      toast('当前文档未检测到可美化的 Markdown 表格');
      return;
    }
    const next = out.join('\n');
    if (next !== ta.value) {
      replaceEditorRange(ta, 0, ta.value.length, next);
      toast(`已美化 ${formattedCount} 个表格`);
    } else {
      toast('表格已是对齐状态');
    }
  }

  // ===== 行编辑快捷键（移动/复制/删除当前行） =====
  function getCurrentLineBounds(ta) {
    const val = ta.value;
    const start = ta.selectionStart;
    const lineStart = val.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = val.indexOf('\n', ta.selectionEnd);
    if (lineEnd === -1) lineEnd = val.length;
    return { lineStart, lineEnd };
  }

  function moveCurrentLine(dir) {
    const ta = $('editor-textarea');
    const lines = ta.value.split('\n');
    const rowIdx = ta.value.slice(0, ta.selectionStart).split('\n').length - 1;
    const targetIdx = rowIdx + dir;
    if (targetIdx < 0 || targetIdx >= lines.length) return;
    const tmp = lines[rowIdx];
    lines[rowIdx] = lines[targetIdx];
    lines[targetIdx] = tmp;
    const newVal = lines.join('\n');
    let caret = 0;
    for (let i = 0; i < targetIdx; i++) caret += lines[i].length + 1;
    replaceEditorRange(ta, 0, ta.value.length, newVal);
    ta.setSelectionRange(caret, caret);
  }

  function duplicateCurrentLine() {
    const ta = $('editor-textarea');
    const { lineStart, lineEnd } = getCurrentLineBounds(ta);
    const text = ta.value.slice(lineStart, lineEnd);
    replaceEditorRange(ta, lineEnd, lineEnd, '\n' + text);
  }

  function deleteCurrentLine() {
    const ta = $('editor-textarea');
    const { lineStart, lineEnd } = getCurrentLineBounds(ta);
    if (lineEnd < ta.value.length) {
      replaceEditorRange(ta, lineStart, lineEnd + 1, '');
    } else if (lineStart > 0) {
      replaceEditorRange(ta, lineStart - 1, lineEnd, '');
    } else {
      replaceEditorRange(ta, 0, lineEnd, '');
    }
  }

  // ===== 打字机模式 & 禅模式 =====
  function maybeCenterTypewriter() {
    if (!state.settings.typewriterMode) return;
    const ta = $('editor-textarea');
    const row = ta.value.slice(0, ta.selectionStart).split('\n').length;
    const target = lineToEditorScrollTop(row);
    ta.scrollTop = Math.max(0, target - ta.clientHeight * 0.42);
  }

  function toggleZenMode(force) {
    const nextZen = typeof force === 'boolean' ? force : !state.zenMode;
    if (nextZen === state.zenMode) return;
    if (nextZen) {
      state.preZenViewMode = state.settings.viewMode || 'split';
      state.zenMode = true;
      document.querySelector('.app-shell').classList.add('zen-mode');
      $('zen-exit-btn').classList.remove('hidden');
      setViewMode('edit', true, true);
      $('editor-textarea').focus();
    } else {
      state.zenMode = false;
      document.querySelector('.app-shell').classList.remove('zen-mode');
      $('zen-exit-btn').classList.add('hidden');
      setViewMode(state.preZenViewMode || state.settings.viewMode || 'split', true);
    }
    updateGutter(true);
  }

  // ===== 外部变更检测 =====
  function hideExternalBanner() {
    $('external-change-banner').classList.add('hidden');
    state.externalChangedPath = '';
  }

  async function checkExternalFileChange() {
    const tab = getActiveTab();
    if (!tab || !tab.path || !tab.mtime) return;
    try {
      const res = await apiGet('/api/file/stat?path=' + encodeURIComponent(tab.path));
      if (!res.ok || !res.exists) return;
      if (res.mtime && res.mtime !== tab.mtime) {
        if (state.ignoredExternalMtime.get(tab.path) === res.mtime) return;
        state.externalChangedPath = tab.path;
        $('external-change-banner').dataset.mtime = res.mtime;
        $('external-change-banner').classList.remove('hidden');
      }
    } catch {}
  }

  // ===== 斜杠命令与 [[ 双链自动补全 =====
  const SLASH_COMMANDS = [
    { label: '一级标题', desc: '# ', insert: '# ' },
    { label: '二级标题', desc: '## ', insert: '## ' },
    { label: '三级标题', desc: '### ', insert: '### ' },
    { label: '任务列表项', desc: '- [ ] ', insert: '- [ ] ' },
    { label: '提示块 (TIP)', desc: 'Callout', insert: '> [!TIP] 提示\n> ' },
    { label: '警告块 (WARNING)', desc: 'Callout', insert: '> [!WARNING] 警告\n> ' },
    { label: '代码块', desc: '```', insert: '```javascript\n\n```' },
    { label: '数学公式块', desc: '$$ ... $$', insert: '$$\nE = mc^2\n$$' },
    { label: 'Mermaid 流程图', desc: 'flowchart', insert: '```mermaid\nflowchart LR\n  A[开始] --> B[结束]\n```' },
    { label: 'Mermaid 时序图', desc: 'sequence', insert: '```mermaid\nsequenceDiagram\n  Alice->>Bob: 你好\n  Bob-->>Alice: 收到\n```' },
    { label: 'Mermaid 饼图', desc: 'pie', insert: '```mermaid\npie title 示例占比\n  "A": 60\n  "B": 40\n```' },
    { label: 'Markdown 表格', desc: '3×3', insert: '| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| A | B | C |' },
    { label: '自动目录 [TOC]', desc: 'TOC', insert: '[TOC]' },
    { label: '双向链接 [[ ]]', desc: 'WikiLink', insert: '[[]]' },
    { label: '分割线', desc: '---', insert: '---' },
    { label: '今日日期', desc: 'Date', dynamic: () => getTodayStr() }
  ];

  function hideAutocomplete() {
    state.acState = null;
    $('autocomplete-popup').classList.add('hidden');
  }

  function getCaretPopupCoords(ta) {
    const rect = ta.getBoundingClientRect();
    const cs = getComputedStyle(ta);
    const div = document.createElement('div');
    const props = ['fontFamily', 'fontSize', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'tabSize', 'wordWrap', 'overflowWrap'];
    div.style.cssText = 'position:fixed;top:-9999px;left:-9999px;visibility:hidden;white-space:pre-wrap;box-sizing:border-box;';
    div.style.width = ta.clientWidth + 'px';
    props.forEach((p) => (div.style[p] = cs[p]));
    div.textContent = ta.value.slice(0, ta.selectionStart);
    const span = document.createElement('span');
    span.textContent = '|';
    div.appendChild(span);
    document.body.appendChild(div);
    const sr = span.getBoundingClientRect();
    const dr = div.getBoundingClientRect();
    document.body.removeChild(div);
    const x = rect.left + (sr.left - dr.left) - ta.scrollLeft;
    const y = rect.top + (sr.top - dr.top) - ta.scrollTop + 26;
    return {
      x: Math.max(12, Math.min(window.innerWidth - 260, x)),
      y: Math.max(12, Math.min(window.innerHeight - 240, y))
    };
  }

  function renderAutocompletePopup() {
    const popup = $('autocomplete-popup');
    const st = state.acState;
    if (!st || !st.items.length) {
      hideAutocomplete();
      return;
    }
    popup.innerHTML = '';
    st.items.forEach((it, idx) => {
      const row = document.createElement('div');
      row.className = 'ac-item' + (idx === st.index ? ' active' : '');
      row.innerHTML = '<span></span><span class="ac-desc"></span>';
      row.querySelector('span').textContent = it.label;
      row.querySelector('.ac-desc').textContent = it.desc || '';
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applyAutocompleteItem(idx);
      });
      popup.appendChild(row);
    });
    const pos = getCaretPopupCoords($('editor-textarea'));
    popup.style.left = pos.x + 'px';
    popup.style.top = pos.y + 'px';
    popup.classList.remove('hidden');
    const activeEl = popup.querySelector('.ac-item.active');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }

  function applyAutocompleteItem(idx) {
    const st = state.acState;
    if (!st || !st.items[idx]) return;
    const item = st.items[idx];
    const ta = $('editor-textarea');
    const text = typeof item.dynamic === 'function' ? item.dynamic() : item.insert;
    replaceEditorRange(ta, st.start, st.end, text);
    hideAutocomplete();
  }

  function checkAutocompleteTrigger() {
    if (state.settings.slashComplete === false) {
      hideAutocomplete();
      return;
    }
    const ta = $('editor-textarea');
    const pos = ta.selectionStart;
    if (pos !== ta.selectionEnd) {
      hideAutocomplete();
      return;
    }
    const before = ta.value.slice(0, pos);
    const lineStart = before.lastIndexOf('\n') + 1;
    const lineBefore = before.slice(lineStart);

    // 优先检测 [[ 双链补全
    const wikiMatch = lineBefore.match(/\[\[([^\]|[\n]*)$/);
    if (wikiMatch) {
      const kw = wikiMatch[1].toLowerCase();
      const items = state.wsIndex.files
        .filter((f) => !kw || (f.stem || f.name).toLowerCase().includes(kw))
        .slice(0, 12)
        .map((f) => ({
          label: f.stem || f.name,
          desc: f.relPath,
          insert: `${f.stem || f.name}]]`
        }));
      if (items.length) {
        state.acState = { mode: 'wiki', start: pos - wikiMatch[1].length, end: pos, items, index: 0 };
        renderAutocompletePopup();
        return;
      }
    }

    // 检测行首或空白后的 / 斜杠命令
    const slashMatch = lineBefore.match(/(?:^|\s)\/([a-zA-Z0-9\u4e00-\u9fa5]*)$/);
    if (slashMatch) {
      const kw = slashMatch[1].toLowerCase();
      const items = SLASH_COMMANDS.filter((c) => !kw || c.label.toLowerCase().includes(kw) || c.desc.toLowerCase().includes(kw));
      if (items.length) {
        state.acState = { mode: 'slash', start: pos - slashMatch[1].length - 1, end: pos, items, index: 0 };
        renderAutocompletePopup();
        return;
      }
    }

    hideAutocomplete();
  }

  // ===== 命令面板 / 快速切换器 =====
  function getBuiltinCommands() {
    return [
      { label: '打开知识图谱', desc: 'Ctrl+G', run: () => openGraphModal('global') },
      { label: '打开局部知识图谱', desc: '当前笔记', run: () => openGraphModal('local') },
      { label: '打开 / 创建每日笔记', desc: 'Ctrl+Shift+T', run: openDailyNote },
      { label: '全工作区全文搜索', desc: 'Ctrl+Shift+F', run: () => { activateSidebarPanel('search'); setTimeout(() => $('ws-search-input').focus(), 20); } },
      { label: '切换禅模式（专注写作）', desc: 'Ctrl+Shift+Z', run: () => toggleZenMode() },
      { label: '切换打字机模式', desc: '光标居中', run: () => updateSetting('typewriterMode', !state.settings.typewriterMode) },
      { label: '美化文档中的所有表格', desc: '对齐列宽', run: formatAllTablesInEditor },
      { label: '可视化创建表格', desc: '行列配置', run: openTableModal },
      { label: '新建文档标签页', desc: 'Ctrl+N', run: () => createTab({ title: '未命名.md', content: '' }) },
      { label: '打开本地文件', desc: 'Ctrl+O', run: openFileDialog },
      { label: '打开工作区文件夹', desc: 'Ctrl+Shift+O', run: openFolderDialog },
      { label: '保存当前文档', desc: 'Ctrl+S', run: () => saveTab(getActiveTab(), false) },
      { label: '导出独立 HTML', desc: '含内嵌图片', run: exportHtml },
      { label: '打印 / 导出 PDF', desc: 'Ctrl+P', run: () => window.print() },
      { label: '切换到纯编辑模式', desc: 'Ctrl+1', run: () => setViewMode('edit') },
      { label: '切换到分栏模式', desc: 'Ctrl+2', run: () => setViewMode('split') },
      { label: '切换到阅读模式', desc: 'Ctrl+3', run: () => setViewMode('read') },
      { label: '收藏 / 取消星标当前文档', desc: 'Bookmark', run: toggleBookmark },
      { label: '切换明暗主题', desc: 'Light/Dark', run: () => { const dark = state.settings.theme === 'dark' || state.settings.theme === 'ocean'; updateSetting('theme', dark ? 'light' : 'dark'); } },
      { label: '切换侧边栏显示', desc: 'Ctrl+B', run: () => updateSetting('sidebarVisible', !state.settings.sidebarVisible) },
      { label: '查看反向链接面板', desc: '双链', run: () => activateSidebarPanel('links') },
      { label: '查看全局标签面板', desc: 'Tags', run: () => activateSidebarPanel('tags') },
      { label: '插入模板：每日复盘', desc: 'Template', run: () => insertText(fillTemplate('daily', (getActiveTab() || {}).title)) },
      { label: '插入模板：会议纪要', desc: 'Template', run: () => insertText(fillTemplate('meeting', '会议标题')) },
      { label: '插入模板：技术方案', desc: 'Template', run: () => insertText(fillTemplate('tech', '方案标题')) },
      { label: '插入 [TOC] 目录', desc: '目录', run: () => insertText('\n[TOC]\n') },
      { label: '打开偏好设置', desc: 'Ctrl+,', run: () => { syncSettingsModalValues(); $('settings-modal').classList.remove('hidden'); } }
    ];
  }

  function openCommandPalette(prefill) {
    $('command-modal').classList.remove('hidden');
    const input = $('command-input');
    input.value = prefill || '';
    input.focus();
    updateCommandList();
  }

  function closeCommandPalette() {
    $('command-modal').classList.add('hidden');
  }

  function updateCommandList() {
    const raw = $('command-input').value;
    const isCmd = raw.startsWith('>');
    const kw = (isCmd ? raw.slice(1) : raw).trim().toLowerCase();
    let items;
    if (isCmd) {
      items = getBuiltinCommands().filter((c) => !kw || c.label.toLowerCase().includes(kw) || c.desc.toLowerCase().includes(kw));
    } else {
      items = state.wsIndex.files
        .filter((f) => !kw || (f.stem || f.name).toLowerCase().includes(kw) || (f.relPath || '').toLowerCase().includes(kw))
        .slice(0, 40)
        .map((f) => ({
          label: f.stem || f.name,
          desc: f.relPath,
          run: () => openFileByPath(f.path)
        }));
      if (!items.length && !state.workspaceDir) {
        items = getBuiltinCommands().slice(0, 12);
      }
    }
    state.cmdItems = items;
    state.cmdIndex = 0;
    renderCommandItems();
  }

  function renderCommandItems() {
    const wrap = $('command-list');
    wrap.innerHTML = '';
    if (!state.cmdItems.length) {
      wrap.innerHTML = '<div class="empty-hint compact"><p>没有匹配的结果</p></div>';
      return;
    }
    state.cmdItems.forEach((it, idx) => {
      const div = document.createElement('div');
      div.className = 'cmd-item' + (idx === state.cmdIndex ? ' active' : '');
      div.innerHTML = '<span></span><span class="cmd-item-sub"></span>';
      div.querySelector('span').textContent = it.label;
      div.querySelector('.cmd-item-sub').textContent = it.desc || '';
      div.addEventListener('click', () => {
        closeCommandPalette();
        it.run();
      });
      wrap.appendChild(div);
    });
    const activeEl = wrap.querySelector('.cmd-item.active');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }

  // ===== 交互式知识图谱 =====
  function openGraphModal(mode) {
    state.graphMode = mode || 'global';
    document.querySelectorAll('[data-graph-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.graphMode === state.graphMode);
    });
    $('graph-modal').classList.remove('hidden');
    if (!state.graphInstance && window.MarkdownYGraph) {
      state.graphInstance = new window.MarkdownYGraph.KnowledgeGraph($('graph-canvas'), {
        onNodeClick: (node) => {
          closeGraphModal();
          if (node.exists && node.path) {
            openFileByPath(node.path);
          } else {
            openWikiTarget(node.label, '');
          }
        }
      });
    }
    setTimeout(() => {
      if (state.graphInstance) {
        state.graphInstance.resize();
        refreshGraphView();
      }
    }, 30);
  }

  function refreshGraphView() {
    if (!state.graphInstance || !window.MarkdownYGraph) return;
    const tab = getActiveTab();
    const showOrphans = $('graph-show-orphans').checked;
    const data = window.MarkdownYGraph.buildGraphData(
      state.wsIndex.files,
      tab ? tab.path : '',
      state.graphMode,
      showOrphans
    );
    $('graph-title').textContent = `${state.graphMode === 'local' ? '局部' : '全局'}知识图谱 (${data.nodes.length} 节点 · ${data.edges.length} 连接)`;
    state.graphInstance.setData(data, tab ? tab.path : '');
    state.graphInstance.setFilter($('graph-filter-input').value || '');
  }

  function closeGraphModal() {
    $('graph-modal').classList.add('hidden');
    if (state.graphInstance) state.graphInstance.destroy();
  }

  // ===== 导出真正独立的单文件 HTML =====
  async function inlineLocalImagesForExport(rootEl) {
    const imgs = Array.from(rootEl.querySelectorAll('img'));
    const MAX_SINGLE = 10 * 1024 * 1024;
    const MAX_TOTAL = 30 * 1024 * 1024;
    let totalBytes = 0;

    for (const img of imgs) {
      const src = img.getAttribute('src') || '';
      if (!src.startsWith('/api/asset')) continue;
      try {
        const res = await fetch(src, { headers: buildAuthHeaders() });
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size > MAX_SINGLE || totalBytes + blob.size > MAX_TOTAL) continue;
        totalBytes += blob.size;
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        img.setAttribute('src', String(dataUrl));
      } catch {
        // 单张图片失败不中断整体导出
      }
    }
  }

  async function exportHtml() {
    const tab = getActiveTab();
    if (!tab) return;
    if (state.previewDirty) renderCurrentTab();
    const defaultHtmlName = (tab.title || 'document').replace(/\.[^.]+$/, '') + '.html';
    const dlg = await apiPost('/api/dialog/save', {
      defaultName: defaultHtmlName,
      filter: 'HTML Document (*.html)|*.html|All Files (*.*)|*.*',
      initialDir: tab.dir || state.workspaceDir || state.docsDir
    });
    if (!dlg.ok || dlg.canceled || !dlg.path) return;

    const cssText = await fetch('/css/style.css').then((r) => r.text());
    const clone = $('preview-content').cloneNode(true);
    await inlineLocalImagesForExport(clone);
    const bodyHtml = clone.innerHTML;
    const s = state.settings;
    const htmlDoc =
      `<!DOCTYPE html>\n<html lang="zh-CN" data-theme="${escHtml(s.theme)}" data-code-theme="${escHtml(s.codeTheme)}">\n` +
      `<head>\n<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1.0">\n` +
      `<title>${escHtml(tab.title)}</title>\n<style>\n${cssText}\n` +
      `html, body { height: auto; overflow: auto; }\n` +
      `.export-container { padding: 36px 24px 64px; min-height: 100vh; background: var(--bg-preview); }\n` +
      `.markdown-body { --preview-font: ${s.previewFont}; --preview-size: ${s.previewSize}px; --preview-max-width: ${s.previewMaxWidth}; }\n` +
      `.code-copy-btn { display: none; }\n</style>\n</head>\n` +
      `<body><div class="export-container"><article class="markdown-body">${bodyHtml}</article></div></body>\n</html>`;

    const res = await apiPost('/api/file/save', { path: dlg.path, content: htmlDoc });
    if (res.ok) {
      toast('已导出独立 HTML：' + res.name);
    } else {
      toast('导出失败：' + res.error, true);
    }
  }

  // ===== 查找与替换（不抢焦点、保留撤销栈） =====
  function openFindBar() {
    $('find-bar').classList.remove('hidden');
    const ta = $('editor-textarea');
    const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    if (sel && !sel.includes('\n')) {
      $('find-input').value = sel;
    }
    $('find-input').focus();
    $('find-input').select();
    computeFindMatches(false);
  }

  function clearPreviewFindHighlights() {
    state.previewFindRanges = [];
    if (typeof CSS !== 'undefined' && CSS.highlights) {
      CSS.highlights.delete('mdy-find');
      CSS.highlights.delete('mdy-find-current');
    }
  }

  function updatePreviewFindHighlights(scrollCurrent) {
    clearPreviewFindHighlights();
    if (state.settings.viewMode !== 'read' || $('find-bar').classList.contains('hidden')) return;
    const query = $('find-input').value;
    if (!query) return;
    let pattern;
    try {
      pattern = buildFindRegex();
    } catch {
      return;
    }
    if (!pattern) return;

    const root = $('preview-content');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    const ranges = [];
    let node;
    while ((node = walker.nextNode())) {
      const txt = node.nodeValue;
      if (!txt) continue;
      pattern.lastIndex = 0;
      let m;
      while ((m = pattern.exec(txt)) !== null) {
        if (m[0].length > 0) {
          const r = document.createRange();
          r.setStart(node, m.index);
          r.setEnd(node, m.index + m[0].length);
          ranges.push(r);
        }
        if (m[0].length === 0) pattern.lastIndex++;
      }
    }
    state.previewFindRanges = ranges;
    if (!ranges.length) return;

    const curIdx = Math.max(0, Math.min(ranges.length - 1, state.findIndex >= 0 ? state.findIndex : 0));
    if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined') {
      CSS.highlights.set('mdy-find', new Highlight(...ranges));
      CSS.highlights.set('mdy-find-current', new Highlight(ranges[curIdx]));
    }
    if (scrollCurrent) {
      const pv = $('preview-pane');
      const rect = ranges[curIdx].getBoundingClientRect();
      const pvRect = pv.getBoundingClientRect();
      const offsetTop = rect.top - pvRect.top + pv.scrollTop;
      pv.scrollTop = Math.max(0, offsetTop - pv.clientHeight * 0.4);
    }
  }

  function closeFindBar(focusEditor) {
    $('find-bar').classList.add('hidden');
    clearPreviewFindHighlights();
    if (focusEditor !== false && state.settings.viewMode !== 'read') {
      $('editor-textarea').focus();
    }
  }

  function buildFindRegex() {
    const query = $('find-input').value;
    if (!query) return null;
    const flags = state.findCase ? 'g' : 'gi';
    return state.findRegex
      ? new RegExp(query, flags)
      : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  }

  function scrollEditorToOffset(ta, offset) {
    const row = ta.value.slice(0, offset).split('\n').length;
    const targetTop = lineToEditorScrollTop(row);
    const viewH = ta.clientHeight || 300;
    if (targetTop < ta.scrollTop || targetTop > ta.scrollTop + viewH - 60) {
      ta.scrollTop = Math.max(0, targetTop - viewH * 0.35);
    }
  }

  function computeFindMatches(shouldFocusEditor) {
    const query = $('find-input').value;
    const ta = $('editor-textarea');
    const text = ta.value;
    state.findMatches = [];
    state.findIndex = -1;
    if (!query) {
      $('find-status').textContent = '0/0';
      return;
    }
    try {
      const pattern = buildFindRegex();
      let m;
      while ((m = pattern.exec(text)) !== null) {
        state.findMatches.push({ start: m.index, end: m.index + m[0].length });
        if (m[0].length === 0) pattern.lastIndex++;
      }
      if (state.findMatches.length) {
        state.findIndex = 0;
        selectFindMatch(0, Boolean(shouldFocusEditor));
      } else {
        clearPreviewFindHighlights();
        $('find-status').textContent = '0/0';
      }
    } catch {
      clearPreviewFindHighlights();
      $('find-status').textContent = '语法错';
    }
  }

  function selectFindMatch(idx, focusEditor) {
    if (!state.findMatches.length) return;
    const n = state.findMatches.length;
    state.findIndex = ((idx % n) + n) % n;
    const m = state.findMatches[state.findIndex];
    const ta = $('editor-textarea');
    const prevFocus = document.activeElement;
    if (state.settings.viewMode === 'read') {
      updatePreviewFindHighlights(true);
      const pvCount = state.previewFindRanges.length || n;
      $('find-status').textContent = `${Math.min(state.findIndex + 1, pvCount)}/${pvCount}`;
      return;
    }
    if (focusEditor) ta.focus();
    ta.setSelectionRange(m.start, m.end);
    scrollEditorToOffset(ta, m.start);
    if (!focusEditor && prevFocus && prevFocus !== ta && typeof prevFocus.focus === 'function') {
      prevFocus.focus({ preventScroll: true });
    }
    $('find-status').textContent = `${state.findIndex + 1}/${n}`;
  }

  function replaceCurrentMatch() {
    if (state.findIndex < 0 || !state.findMatches.length) return;
    const curIdx = state.findIndex;
    const m = state.findMatches[curIdx];
    const ta = $('editor-textarea');
    const repVal = $('replace-input').value;
    const prevFocus = document.activeElement;
    replaceEditorRange(ta, m.start, m.end, repVal);
    computeFindMatches(false);
    if (state.findMatches.length > 0) {
      selectFindMatch(Math.min(curIdx, state.findMatches.length - 1), false);
    }
    if (prevFocus && typeof prevFocus.focus === 'function') {
      prevFocus.focus({ preventScroll: true });
    }
  }

  function replaceAllMatches() {
    const query = $('find-input').value;
    if (!query) return;
    const ta = $('editor-textarea');
    const repVal = $('replace-input').value;
    try {
      const pattern = buildFindRegex();
      const matches = ta.value.match(pattern);
      const count = matches ? matches.length : 0;
      if (count === 0) {
        toast('未找到匹配项');
        return;
      }
      const nextText = state.findRegex
        ? ta.value.replace(pattern, repVal)
        : ta.value.replace(pattern, () => repVal);
      const prevFocus = document.activeElement;
      replaceEditorRange(ta, 0, ta.value.length, nextText);
      computeFindMatches(false);
      if (prevFocus && typeof prevFocus.focus === 'function') {
        prevFocus.focus({ preventScroll: true });
      }
      toast(`已替换 ${count} 处`);
    } catch {
      toast('正则表达式无效', true);
    }
  }

  // ===== 拖动分隔条 =====
  function setupResizers() {
    // 侧边栏拖动
    const sbResizer = $('sidebar-resizer');
    sbResizer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      sbResizer.classList.add('dragging');
      const onMove = (ev) => {
        const w = Math.max(180, Math.min(460, ev.clientX));
        $('sidebar').style.width = w + 'px';
        state.settings.sidebarWidth = w;
      };
      const onUp = () => {
        sbResizer.classList.remove('dragging');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        persistSettings();
        updateGutter(true);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    // 编辑/预览分栏拖动（通过 CSS 变量持久化，不污染模式切换）
    const paneResizer = $('pane-resizer');
    paneResizer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      paneResizer.classList.add('dragging');
      const mainEl = $('main-panes');
      const mainRect = mainEl.getBoundingClientRect();
      const onMove = (ev) => {
        const ratio = Math.max(20, Math.min(80, ((ev.clientX - mainRect.left) / mainRect.width) * 100));
        state.settings.splitRatio = Number(ratio.toFixed(2));
        mainEl.style.setProperty('--split-ratio', state.settings.splitRatio + '%');
      };
      const onUp = () => {
        paneResizer.classList.remove('dragging');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        persistSettings();
        updateGutter(true);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  // ===== 心跳保活与单实例外部文件队列接收 =====
  function sendHeartbeat() {
    fetch('/api/heartbeat', {
      method: 'POST',
      headers: buildAuthHeaders()
    })
      .then((r) => (r.ok ? r.json() : null))
      .then(async (data) => {
        if (data && Array.isArray(data.pendingFiles) && data.pendingFiles.length > 0) {
          for (const p of data.pendingFiles) {
            if (p && p !== '__FOCUS__') {
              await openFileByPath(p);
            }
          }
        }
      })
      .catch(() => {});
  }

  function startHeartbeat() {
    sendHeartbeat();
    try {
      const workerCode = 'setInterval(function(){ postMessage(1); }, 4000);';
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      const worker = new Worker(URL.createObjectURL(blob));
      worker.onmessage = () => sendHeartbeat();
      state.heartbeatWorker = worker;
    } catch {
      state.heartbeatTimer = setInterval(sendHeartbeat, 4000);
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) sendHeartbeat();
    });
  }

  // ===== 事件绑定 =====
  function bindEvents() {
    const ta = $('editor-textarea');
    const pv = $('preview-pane');

    ta.addEventListener('input', onEditorInput);
    ta.addEventListener('click', () => {
      updateCursorStatus();
      maybeCenterTypewriter();
      hideAutocomplete();
    });
    ta.addEventListener('keyup', (e) => {
      updateCursorStatus();
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        maybeCenterTypewriter();
        if (state.acState) checkAutocompleteTrigger();
      }
    });

    // 监听编辑区宽度变化重算折行行号
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (state.settings.wordWrap && state.settings.showLineNumbers && state.settings.viewMode !== 'read') {
          updateGutter(true);
        }
      });
      ro.observe(ta);
    }

    // 双向精确同步滚动 + 大纲联动高亮
    ta.addEventListener('scroll', () => {
      $('editor-gutter').scrollTop = ta.scrollTop;
      updateActiveOutlineByScroll();
      if (!state.settings.syncScroll || state.settings.viewMode !== 'split' || state.syncLock === 'preview') return;
      state.syncLock = 'editor';
      syncEditorToPreview();
      clearTimeout(ta._syncTimer);
      ta._syncTimer = setTimeout(() => (state.syncLock = null), 60);
    });

    pv.addEventListener('scroll', () => {
      updateActiveOutlineByScroll();
      if (!state.settings.syncScroll || state.settings.viewMode !== 'split' || state.syncLock === 'editor') return;
      state.syncLock = 'preview';
      syncPreviewToEditor();
      clearTimeout(pv._syncTimer);
      pv._syncTimer = setTimeout(() => (state.syncLock = null), 60);
    });

    // 自动补全、括号配对、行操作、Tab 缩进与 Enter 智能列表续行
    ta.addEventListener('keydown', (e) => {
      // 1. 优先响应光标自动补全浮层
      if (state.acState && !$('autocomplete-popup').classList.contains('hidden')) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          state.acState.index = (state.acState.index + 1) % state.acState.items.length;
          renderAutocompletePopup();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          state.acState.index = (state.acState.index - 1 + state.acState.items.length) % state.acState.items.length;
          renderAutocompletePopup();
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          applyAutocompleteItem(state.acState.index);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          hideAutocomplete();
          return;
        }
      }

      // 2. Alt+↑/↓ 移动当前行
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        moveCurrentLine(e.key === 'ArrowUp' ? -1 : 1);
        return;
      }

      // 3. 括号与符号自动配对 / 选区包裹
      if (state.settings.autoPair !== false && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const pairMap = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
        const wrapOnly = { '*': '*', '~': '~', '=': '=' };
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        if (start !== end && (pairMap[e.key] || wrapOnly[e.key])) {
          e.preventDefault();
          const close = pairMap[e.key] || wrapOnly[e.key];
          const sel = ta.value.slice(start, end);
          replaceEditorRange(ta, start, end, e.key + sel + close);
          ta.setSelectionRange(start + 1, end + 1);
          return;
        }
        if (start === end && pairMap[e.key]) {
          // 跳过已存在的闭合字符
          if ((e.key === '"' || e.key === "'" || e.key === '`') && ta.value[start] === e.key) {
            e.preventDefault();
            ta.setSelectionRange(start + 1, start + 1);
            return;
          }
          e.preventDefault();
          replaceEditorRange(ta, start, end, e.key + pairMap[e.key]);
          ta.setSelectionRange(start + 1, start + 1);
          if (e.key === '[') checkAutocompleteTrigger();
          return;
        }
        if (start === end && (e.key === ')' || e.key === ']' || e.key === '}') && ta.value[start] === e.key) {
          e.preventDefault();
          ta.setSelectionRange(start + 1, start + 1);
          return;
        }
      }

      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const spaces = ' '.repeat(Number(state.settings.tabSize) || 2);
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        if (start === end && !e.shiftKey) {
          replaceEditorRange(ta, start, end, spaces);
          return;
        }
        const lineStart = ta.value.lastIndexOf('\n', start - 1) + 1;
        const block = ta.value.slice(lineStart, end);
        const updated = e.shiftKey
          ? block.replace(new RegExp('^' + spaces, 'gm'), '')
          : block.replace(/^/gm, spaces);
        replaceEditorRange(ta, lineStart, end, updated);
        ta.setSelectionRange(lineStart, lineStart + updated.length);
      } else if (e.key === 'Enter' && state.settings.smartEnter && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
        const pos = ta.selectionStart;
        const lineStart = ta.value.lastIndexOf('\n', pos - 1) + 1;
        const curLine = ta.value.slice(lineStart, pos);
        const m = curLine.match(/^(\s*)(- \[[ xX]\] |[-*+] |\d+\. |> )(.*)$/);
        if (m) {
          e.preventDefault();
          if (m[3].trim() === '') {
            replaceEditorRange(ta, lineStart, pos, '');
          } else {
            let nextPrefix = m[2];
            if (/^\d+\. $/.test(nextPrefix)) {
              nextPrefix = Number(parseInt(nextPrefix, 10)) + 1 + '. ';
            } else if (/^- \[[xX]\] $/.test(nextPrefix)) {
              nextPrefix = '- [ ] ';
            }
            replaceEditorRange(ta, pos, ta.selectionEnd, '\n' + m[1] + nextPrefix);
          }
        }
      }
    });

    // 粘贴剪贴板截图自动保存
    ta.addEventListener('paste', async (e) => {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          e.preventDefault();
          const blob = item.getAsFile();
          if (!blob) return;
          const rawExt = (item.type.split('/')[1] || 'png').toLowerCase();
          const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
          const reader = new FileReader();
          reader.onload = async () => {
            const tab = getActiveTab();
            const res = await apiPost('/api/image/save', {
              docDir: (tab && tab.dir) || state.workspaceDir || state.docsDir,
              ext,
              base64: reader.result
            });
            if (res.ok) {
              insertText(`![图片](${res.relativePath})`);
              toast('截图已保存至 ' + res.relativePath);
            } else {
              toast('保存图片失败：' + (res.error || ''), true);
            }
          };
          reader.readAsDataURL(blob);
          return;
        }
      }
    });

    // 顶部按钮与标签栏双击新建
    $('btn-toggle-sidebar').addEventListener('click', () => {
      updateSetting('sidebarVisible', !state.settings.sidebarVisible);
    });
    $('btn-new').addEventListener('click', () => createTab({ title: '未命名.md', content: '' }));
    $('btn-new-tab').addEventListener('click', () => createTab({ title: '未命名.md', content: '' }));
    $('tabs-container').addEventListener('dblclick', (e) => {
      if (e.target === $('tabs-container')) {
        createTab({ title: '未命名.md', content: '' });
      }
    });
    $('btn-open').addEventListener('click', openFileDialog);
    $('btn-open-folder').addEventListener('click', openFolderDialog);
    $('btn-save').addEventListener('click', () => saveTab(getActiveTab(), false));
    $('btn-save-as').addEventListener('click', () => saveTabAs(getActiveTab()));
    $('btn-find').addEventListener('click', openFindBar);
    $('btn-command-palette').addEventListener('click', () => openCommandPalette('>'));
    $('btn-daily-note').addEventListener('click', openDailyNote);
    $('btn-open-graph').addEventListener('click', () => openGraphModal('global'));
    $('btn-bookmark').addEventListener('click', toggleBookmark);
    $('btn-zen-mode').addEventListener('click', () => toggleZenMode());
    $('zen-exit-btn').addEventListener('click', () => toggleZenMode(false));

    // 状态栏字数点击显示文档统计详情
    $('status-words').addEventListener('click', () => {
      const text = $('editor-textarea').value;
      const lines = text.split('\n').length;
      const headings = state.tocItems.length;
      const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
      const en = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
      toast(`统计：${lines} 行 · ${headings} 标题 · ${cjk} 中文字 · ${en} 英文词 · ${text.length} 字符`);
    });

    // 外部变更横幅
    $('btn-ext-reload').addEventListener('click', async () => {
      const tab = getActiveTab();
      if (!tab || !tab.path) return;
      const res = await apiGet('/api/file?path=' + encodeURIComponent(tab.path));
      if (res.ok) {
        tab.content = res.content;
        tab.savedContent = res.content;
        tab.mtime = res.mtime || '';
        tab.encoding = res.encoding || 'UTF-8';
        $('editor-textarea').value = res.content;
        $('status-encoding').textContent = tab.encoding;
        renderTabs();
        renderCurrentTab();
        updateGutter(true);
        updateStats();
        hideExternalBanner();
        toast('已重新加载最新文件');
      }
    });
    $('btn-ext-ignore').addEventListener('click', () => {
      const mtime = $('external-change-banner').dataset.mtime || '';
      if (state.externalChangedPath && mtime) {
        state.ignoredExternalMtime.set(state.externalChangedPath, mtime);
      }
      hideExternalBanner();
    });

    window.addEventListener('focus', () => {
      sendHeartbeat();
      checkExternalFileChange();
    });

    // 预览区普通超链接统一拦截（页内锚点平滑滚动、相对本地 .md 在标签页中打开）
    $('preview-content').addEventListener('click', (e) => {
      const a = e.target.closest('a');
      if (!a || a.classList.contains('wiki-link')) return;
      const href = (a.getAttribute('href') || '').trim();
      if (!href) return;
      if (href.startsWith('#')) {
        e.preventDefault();
        let targetId = href.slice(1);
        try { targetId = decodeURIComponent(targetId); } catch {}
        const targetEl = document.getElementById(targetId);
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        return;
      }
      if (/^(?:https?:|mailto:|tel:|data:|blob:)/i.test(href)) {
        return;
      }
      e.preventDefault();
      let cleanHref = href;
      try { cleanHref = decodeURIComponent(href); } catch {}
      const hashIdx = cleanHref.indexOf('#');
      const filePart = (hashIdx >= 0 ? cleanHref.slice(0, hashIdx) : cleanHref).trim();
      const headingPart = hashIdx >= 0 ? cleanHref.slice(hashIdx + 1).trim() : '';
      if (!filePart) return;
      const tab = getActiveTab();
      const baseDir = (tab && tab.dir) || state.workspaceDir || state.docsDir;
      const resolved = /^[A-Za-z]:[\\/]/.test(filePart)
        ? normalizeWinPath(filePart)
        : resolveRelativeLocalPath(baseDir, filePart);
      if (!resolved) return;
      if (/\.(?:md|markdown|mdown|mkd|txt|json|ya?ml)$/i.test(resolved)) {
        openFileByPath(resolved, false, { heading: headingPart });
      } else {
        apiPost('/api/file/reveal', { path: resolved });
      }
    });

    $('btn-quick-theme').addEventListener('click', () => {
      const isDark = state.settings.theme === 'dark' || state.settings.theme === 'ocean';
      updateSetting('theme', isDark ? 'light' : 'dark');
    });

    // 视图模式切换
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => setViewMode(btn.dataset.mode));
    });

    // 下拉菜单
    function bindDropdown(btnId, menuId) {
      const btn = $(btnId);
      const menu = $(menuId);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        document.querySelectorAll('.dropdown-menu').forEach((m) => {
          if (m !== menu) m.classList.add('hidden');
        });
        menu.classList.toggle('hidden');
      });
    }
    bindDropdown('btn-export-menu', 'export-dropdown');
    bindDropdown('btn-code-block-menu', 'code-lang-dropdown');
    bindDropdown('btn-template-menu', 'template-dropdown');
    document.addEventListener('click', () => {
      document.querySelectorAll('.dropdown-menu').forEach((m) => m.classList.add('hidden'));
    });

    document.querySelectorAll('#template-dropdown .dropdown-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.tpl;
        const tab = getActiveTab();
        const title = tab ? tab.title.replace(/\.[^.]+$/, '') : '未命名';
        insertText(fillTemplate(key, title));
        toast(`已插入模板：${TEMPLATES[key].name}`);
      });
    });

    $('btn-export-html').addEventListener('click', exportHtml);
    $('btn-print-pdf').addEventListener('click', () => window.print());
    $('btn-copy-html').addEventListener('click', async () => {
      if (state.previewDirty) renderCurrentTab();
      try {
        await navigator.clipboard.writeText($('preview-content').innerHTML);
        toast('已复制渲染后的 HTML');
      } catch {
        toast('复制失败', true);
      }
    });

    // 格式工具栏
    document.querySelectorAll('.fmt-btn[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => handleFormatAction(btn.dataset.action));
    });
    document.querySelectorAll('#code-lang-dropdown .dropdown-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lang = btn.dataset.codeLang || '';
        wrapSelection(`\n\`\`\`${lang}\n`, '\n```\n', '// 在此输入代码');
      });
    });

    // 侧边栏切换与工作区操作
    document.querySelectorAll('.sb-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        activateSidebarPanel(tabBtn.dataset.panel);
      });
    });

    // 全工作区搜索
    $('ws-search-input').addEventListener('input', () => {
      clearTimeout(state.wsSearchTimer);
      state.wsSearchTimer = setTimeout(runWorkspaceSearch, 220);
    });
    $('ws-search-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(state.wsSearchTimer);
        runWorkspaceSearch();
      }
    });
    $('btn-ws-search-case').addEventListener('click', (e) => {
      state.wsSearchCase = !state.wsSearchCase;
      e.currentTarget.classList.toggle('active', state.wsSearchCase);
      runWorkspaceSearch();
    });
    $('btn-ws-search-regex').addEventListener('click', (e) => {
      state.wsSearchRegex = !state.wsSearchRegex;
      e.currentTarget.classList.toggle('active', state.wsSearchRegex);
      runWorkspaceSearch();
    });

    // 反向链接局部图谱 & 标签筛选清除
    $('btn-open-local-graph').addEventListener('click', () => openGraphModal('local'));
    $('btn-clear-tag-filter').addEventListener('click', () => {
      state.selectedTag = '';
      renderTagsPanel();
    });

    // 命令面板事件
    $('command-input').addEventListener('input', updateCommandList);
    $('command-input').addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (state.cmdItems.length) {
          state.cmdIndex = (state.cmdIndex + 1) % state.cmdItems.length;
          renderCommandItems();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (state.cmdItems.length) {
          state.cmdIndex = (state.cmdIndex - 1 + state.cmdItems.length) % state.cmdItems.length;
          renderCommandItems();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const item = state.cmdItems[state.cmdIndex];
        if (item) {
          closeCommandPalette();
          item.run();
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeCommandPalette();
      }
    });
    $('command-modal').addEventListener('click', (e) => {
      if (e.target === $('command-modal')) closeCommandPalette();
    });

    // 知识图谱弹窗事件
    $('btn-close-graph').addEventListener('click', closeGraphModal);
    $('graph-modal').addEventListener('click', (e) => {
      if (e.target === $('graph-modal')) closeGraphModal();
    });
    document.querySelectorAll('[data-graph-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.graphMode = btn.dataset.graphMode;
        document.querySelectorAll('[data-graph-mode]').forEach((b) => b.classList.toggle('active', b === btn));
        refreshGraphView();
      });
    });
    $('graph-show-orphans').addEventListener('change', refreshGraphView);
    $('graph-filter-input').addEventListener('input', (e) => {
      if (state.graphInstance) state.graphInstance.setFilter(e.target.value);
    });
    $('btn-graph-reset').addEventListener('click', () => {
      if (state.graphInstance) state.graphInstance.resetView();
    });

    // 表格创建器事件
    $('btn-close-table-modal').addEventListener('click', closeTableModal);
    $('btn-table-cancel').addEventListener('click', closeTableModal);
    $('btn-table-insert').addEventListener('click', insertGeneratedTable);
    $('table-modal').addEventListener('click', (e) => {
      if (e.target === $('table-modal')) closeTableModal();
    });

    $('file-filter-input').addEventListener('input', renderFileTree);
    $('btn-ws-refresh').addEventListener('click', refreshWorkspace);
    $('btn-ws-new-file').addEventListener('click', () => {
      promptCreateInDirectory(state.workspaceDir, state.workspaceName, false);
    });

    $('btn-ws-new-folder').addEventListener('click', () => {
      promptCreateInDirectory(state.workspaceDir, state.workspaceName, true);
    });

    $('btn-clear-recent').addEventListener('click', () => {
      state.settings.recentFiles = [];
      persistSettings();
      renderRecentList();
    });

    // 状态栏快捷开关
    $('btn-status-sync').addEventListener('click', () => {
      updateSetting('syncScroll', !state.settings.syncScroll);
    });
    $('btn-status-wrap').addEventListener('click', () => {
      updateSetting('wordWrap', !state.settings.wordWrap);
    });

    // 查找替换事件
    $('find-input').addEventListener('input', () => computeFindMatches(false));
    $('find-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        selectFindMatch(state.findIndex + (e.shiftKey ? -1 : 1), false);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeFindBar(true);
      }
    });
    $('replace-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        replaceCurrentMatch();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeFindBar(true);
      }
    });
    $('btn-find-prev').addEventListener('click', () => selectFindMatch(state.findIndex - 1, false));
    $('btn-find-next').addEventListener('click', () => selectFindMatch(state.findIndex + 1, false));
    $('btn-find-close').addEventListener('click', () => closeFindBar(true));
    $('btn-find-case').addEventListener('click', (e) => {
      state.findCase = !state.findCase;
      e.currentTarget.classList.toggle('active', state.findCase);
      computeFindMatches(false);
    });
    $('btn-find-regex').addEventListener('click', (e) => {
      state.findRegex = !state.findRegex;
      e.currentTarget.classList.toggle('active', state.findRegex);
      computeFindMatches(false);
    });
    $('btn-replace-one').addEventListener('click', replaceCurrentMatch);
    $('btn-replace-all').addEventListener('click', replaceAllMatches);

    // 图片灯箱关闭
    $('image-lightbox').addEventListener('click', (e) => {
      if (e.target === $('image-lightbox') || e.target === $('lightbox-close')) {
        closeLightbox();
      }
    });
    $('lightbox-close').addEventListener('click', closeLightbox);

    // 设置弹窗事件
    $('btn-settings').addEventListener('click', () => {
      syncSettingsModalValues();
      $('settings-modal').classList.remove('hidden');
    });
    $('btn-close-settings').addEventListener('click', () => $('settings-modal').classList.add('hidden'));
    $('settings-modal').addEventListener('click', (e) => {
      if (e.target === $('settings-modal')) $('settings-modal').classList.add('hidden');
    });

    document.querySelectorAll('.snav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.snav-item').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.stab-pane').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        document.querySelector(`.stab-pane[data-stab-pane="${btn.dataset.stab}"]`).classList.add('active');
      });
    });

    document.querySelectorAll('#ui-theme-picker .theme-card').forEach((btn) => {
      btn.addEventListener('click', () => updateSetting('theme', btn.dataset.themeVal));
    });
    $('set-code-theme').addEventListener('change', (e) => updateSetting('codeTheme', e.target.value));
    $('set-editor-font').addEventListener('change', (e) => updateSetting('editorFont', e.target.value));
    $('set-editor-size').addEventListener('input', (e) => updateSetting('editorSize', Number(e.target.value)));
    $('set-editor-lh').addEventListener('input', (e) => updateSetting('editorLineHeight', Number(e.target.value)));
    $('set-tab-size').addEventListener('change', (e) => updateSetting('tabSize', Number(e.target.value)));
    $('set-line-numbers').addEventListener('change', (e) => updateSetting('showLineNumbers', e.target.checked));
    $('set-word-wrap').addEventListener('change', (e) => updateSetting('wordWrap', e.target.checked));
    $('set-smart-enter').addEventListener('change', (e) => updateSetting('smartEnter', e.target.checked));
    $('set-typewriter').addEventListener('change', (e) => updateSetting('typewriterMode', e.target.checked));
    $('set-autopair').addEventListener('change', (e) => updateSetting('autoPair', e.target.checked));
    $('set-slash-complete').addEventListener('change', (e) => updateSetting('slashComplete', e.target.checked));
    $('set-preview-font').addEventListener('change', (e) => updateSetting('previewFont', e.target.value));
    $('set-preview-size').addEventListener('input', (e) => updateSetting('previewSize', Number(e.target.value)));
    $('set-preview-width').addEventListener('change', (e) => updateSetting('previewMaxWidth', e.target.value));
    $('set-code-ln').addEventListener('change', (e) => updateSetting('codeLineNumbers', e.target.checked));
    $('set-sync-scroll').addEventListener('change', (e) => updateSetting('syncScroll', e.target.checked));
    $('set-interactive-tasks').addEventListener('change', (e) => updateSetting('interactiveTasks', e.target.checked));
    $('set-enable-math').addEventListener('change', (e) => updateSetting('enableMath', e.target.checked));
    $('set-enable-diagrams').addEventListener('change', (e) => updateSetting('enableDiagrams', e.target.checked));
    $('set-enable-wikilinks').addEventListener('change', (e) => updateSetting('enableWikiLinks', e.target.checked));
    $('set-autosave').addEventListener('change', (e) => updateSetting('autoSave', e.target.checked));
    $('set-autosave-interval').addEventListener('change', (e) => updateSetting('autoSaveInterval', Number(e.target.value)));
    $('set-restore-session').addEventListener('change', (e) => updateSetting('restoreSession', e.target.checked));

    $('btn-reset-settings').addEventListener('click', async () => {
      const ok = await showDialog({
        title: '恢复默认设置',
        message: '确定将所有外观、编辑器和阅读偏好恢复为默认值吗？（最近文件记录将保留）',
        okText: '恢复默认'
      });
      if (!ok) return;
      const keepRecent = state.settings.recentFiles || [];
      const keepBookmarks = state.settings.bookmarks || [];
      const keepWs = state.settings.lastWorkspace || '';
      const keepTabs = state.settings.openTabs || [];
      const keepActive = state.settings.activeTabPath || '';
      state.settings = Object.assign({}, DEFAULT_SETTINGS, {
        recentFiles: keepRecent,
        bookmarks: keepBookmarks,
        lastWorkspace: keepWs,
        openTabs: keepTabs,
        activeTabPath: keepActive
      });
      applySettings();
      persistSettings();
      toast('已恢复默认设置');
    });

    // 拖放 .md 文件或图片到窗口
    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      $('drop-overlay').classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) $('drop-overlay').classList.add('hidden');
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      $('drop-overlay').classList.add('hidden');
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      files.forEach((f) => {
        const isImg = (f.type && f.type.startsWith('image/')) || /\.(?:png|jpe?g|gif|webp|bmp)$/i.test(f.name || '');
        if (isImg) {
          const extMatch = (f.name || '').match(/\.([a-zA-Z0-9]+)$/);
          const rawExt = extMatch ? extMatch[1].toLowerCase() : ((f.type.split('/')[1] || 'png').toLowerCase());
          const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
          const reader = new FileReader();
          reader.onload = async () => {
            const tab = getActiveTab();
            const res = await apiPost('/api/image/save', {
              docDir: (tab && tab.dir) || state.workspaceDir || state.docsDir,
              ext,
              base64: reader.result
            });
            if (res.ok) {
              const alt = (f.name || '图片').replace(/\.[^.]+$/, '');
              insertText(`![${alt}](${res.relativePath})`);
              toast('图片已保存并插入：' + res.relativePath);
            } else {
              toast('保存拖入图片失败：' + (res.error || ''), true);
            }
          };
          reader.readAsDataURL(f);
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const tab = createTab({
            title: f.name,
            path: '',
            content: String(reader.result || '')
          });
          tab.savedContent = '';
          renderTabs();
          persistUnsavedDrafts(false);
          toast(`已导入 ${f.name}（点击「保存」可指定存盘路径）`);
        };
        reader.readAsText(f, 'UTF-8');
      });
    });

    // 全局快捷键
    window.addEventListener('keydown', (e) => {
      const ctrl = e.ctrlKey || e.metaKey;
      if (!ctrl) {
        if (e.key === 'Escape') {
          if (!$('command-modal').classList.contains('hidden')) {
            closeCommandPalette();
          } else if (!$('graph-modal').classList.contains('hidden')) {
            closeGraphModal();
          } else if (!$('table-modal').classList.contains('hidden')) {
            closeTableModal();
          } else if (!$('image-lightbox').classList.contains('hidden')) {
            closeLightbox();
          } else if (!$('settings-modal').classList.contains('hidden')) {
            $('settings-modal').classList.add('hidden');
          } else if (!$('find-bar').classList.contains('hidden')) {
            closeFindBar(true);
          } else if (state.zenMode) {
            toggleZenMode(false);
          }
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (e.key === 'Tab') {
        e.preventDefault();
        cycleTab(e.shiftKey ? -1 : 1);
      } else if (key === 'p' && e.shiftKey) {
        e.preventDefault();
        openCommandPalette('>');
      } else if (key === 'e' && !e.shiftKey) {
        e.preventDefault();
        openCommandPalette('');
      } else if (key === 'g' && !e.shiftKey) {
        e.preventDefault();
        openGraphModal('global');
      } else if (key === 't' && e.shiftKey) {
        e.preventDefault();
        openDailyNote();
      } else if (key === 'z' && e.shiftKey) {
        e.preventDefault();
        toggleZenMode();
      } else if (key === 'd' && e.shiftKey) {
        e.preventDefault();
        duplicateCurrentLine();
      } else if (key === 'k' && e.shiftKey) {
        e.preventDefault();
        deleteCurrentLine();
      } else if (key === 'f' && e.shiftKey) {
        e.preventDefault();
        activateSidebarPanel('search');
        setTimeout(() => $('ws-search-input').focus(), 20);
      } else if (key === 's') {
        e.preventDefault();
        if (e.shiftKey) saveTabAs(getActiveTab());
        else saveTab(getActiveTab(), false);
      } else if (key === 'o') {
        e.preventDefault();
        if (e.shiftKey) openFolderDialog();
        else openFileDialog();
      } else if (key === 'n') {
        e.preventDefault();
        createTab({ title: '未命名.md', content: '' });
      } else if (key === 'w') {
        e.preventDefault();
        if (state.activeTabId) closeTab(state.activeTabId);
      } else if (key === 'b') {
        e.preventDefault();
        if (e.shiftKey) handleFormatAction('bold');
        else updateSetting('sidebarVisible', !state.settings.sidebarVisible);
      } else if (key === 'i') {
        e.preventDefault();
        handleFormatAction('italic');
      } else if (key === 'k') {
        e.preventDefault();
        handleFormatAction('link');
      } else if (key === 'f') {
        e.preventDefault();
        openFindBar();
      } else if (key === '1') {
        e.preventDefault();
        setViewMode('edit');
      } else if (key === '2') {
        e.preventDefault();
        setViewMode('split');
      } else if (key === '3') {
        e.preventDefault();
        setViewMode('read');
      } else if (key === ',') {
        e.preventDefault();
        syncSettingsModalValues();
        $('settings-modal').classList.remove('hidden');
      }
    });

    // 未保存更改防误关保护（绝不在此发 shutdown）
    window.addEventListener('beforeunload', (e) => {
      const hasUnsaved = state.tabs.some((t) => t.content !== t.savedContent);
      if (hasUnsaved) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    // 真正离开页面时通知后台优雅退出
    window.addEventListener('pagehide', () => {
      try {
        const url = SESSION_TOKEN
          ? '/api/shutdown?token=' + encodeURIComponent(SESSION_TOKEN)
          : '/api/shutdown';
        navigator.sendBeacon(url, '');
      } catch {}
    });

    setupResizers();
  }

  // ===== 初始化启动 =====
  async function init() {
    bindEvents();
    startHeartbeat();

    try {
      const info = await apiGet('/api/init');
      state.appRoot = info.appRoot || '';
      state.docsDir = info.docsDir || '';
      if (info.settings && typeof info.settings === 'object') {
        state.settings = Object.assign({}, DEFAULT_SETTINGS, info.settings);
      }
      applySettings();
      renderRecentList();
      renderBookmarksList();

      // 恢复工作区
      if (state.settings.restoreSession && state.settings.lastWorkspace) {
        await loadWorkspace(state.settings.lastWorkspace);
      } else if (state.docsDir) {
        await loadWorkspace(state.docsDir);
      }

      // 打开初始文件、恢复上次会话标签页，或打开欢迎文档
      if (info.initialFile) {
        await openFileByPath(info.initialFile);
      } else if (
        state.settings.restoreSession &&
        Array.isArray(state.settings.openTabs) &&
        state.settings.openTabs.length > 0
      ) {
        let openedCount = 0;
        for (const p of state.settings.openTabs) {
          const ok = await openFileByPath(p, true);
          if (ok) openedCount++;
        }
        if (openedCount > 0 && state.settings.activeTabPath) {
          const target = state.tabs.find(
            (t) => t.path && t.path.toLowerCase() === state.settings.activeTabPath.toLowerCase()
          );
          if (target) switchTab(target.id);
        }
        if (openedCount === 0) {
          if (info.defaultDoc) await openFileByPath(info.defaultDoc);
          else createTab({ title: '未命名.md', content: '# 欢迎使用 MarkdownY\n\n开始写作吧！\n' });
        }
      } else if (info.defaultDoc) {
        await openFileByPath(info.defaultDoc);
      } else {
        createTab({ title: '未命名.md', content: '# 欢迎使用 MarkdownY\n\n开始写作吧！\n' });
      }

      if (!info.initialFile) {
        const restoredDrafts = restoreUnsavedDrafts();
        if (restoredDrafts > 0) {
          toast(`已恢复 ${restoredDrafts} 份上次未保存的草稿`);
        }
      }
    } catch {
      applySettings();
      createTab({ title: '未命名.md', content: '# MarkdownY\n\n无法连接到本地桌面服务。\n' });
    }
  }

  init();
})();
