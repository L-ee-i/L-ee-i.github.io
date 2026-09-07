(() => {
  'use strict';

  const MAGIC = 'LEEKBD01';
  const FILE_MAGIC = 'LEEKFL01';
  const REMEMBER_DURATION = 24 * 60 * 60 * 1000;
  const AUTH_DB = 'lee-security-dictionary';
  const AUTH_STORE = 'auth';
  const decoder = new TextDecoder();
  const state = {
    payload: null,
    key: null,
    docsById: new Map(),
    attachmentsById: new Map(),
    attachmentData: new Map(),
    snippets: null,
    failedAttempts: 0
  };
  const $ = (selector) => document.querySelector(selector);
  const unlockView = $('#unlock-view');
  const appView = $('#app-view');
  const unlockForm = $('#unlock-form');
  const passwordInput = $('#password');
  const unlockButton = $('#unlock-button');
  const unlockStatus = $('#unlock-status');
  const content = $('#content');
  const categoryNav = $('#category-nav');
  const searchDialog = $('#search-dialog');
  const searchInput = $('#search-input');
  const searchResults = $('#search-results');
  const rememberLogin = $('#remember-login');
  let bundlePromise = null;

  const escapeHtml = (value) => String(value).replace(/[&<>'"]/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  }[char]));

  const bytesToText = async (bytes) => {
    if (!('DecompressionStream' in window)) throw new Error('当前浏览器不支持本地解压，请使用最新版 Chrome、Edge 或 Firefox。');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return decoder.decode(await new Response(stream).arrayBuffer());
  };

  const loadBundle = async () => {
    const response = await fetch(`./knowledge.enc?v=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('加密知识包尚未部署，请稍后重试。');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (decoder.decode(bytes.slice(0, 8)) !== MAGIC) throw new Error('知识包格式无效。');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const iterations = view.getUint32(8);
    const salt = bytes.slice(12, 28);
    const iv = bytes.slice(28, 40);
    const cipherText = bytes.slice(40);
    return { iterations, salt, iv, cipherText, id: [...salt].map((byte) => byte.toString(16).padStart(2, '0')).join('') };
  };

  const getBundle = () => {
    if (!bundlePromise) bundlePromise = loadBundle().catch((error) => { bundlePromise = null; throw error; });
    return bundlePromise;
  };

  const decryptWithKey = async (key, bundle) => {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bundle.iv }, key, bundle.cipherText);
    return JSON.parse(await bytesToText(new Uint8Array(plain)));
  };

  const decrypt = async (password) => {
    const bundle = await getBundle();
    const passwordBytes = new TextEncoder().encode(password);
    const material = await crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveKey']);
    passwordBytes.fill(0);
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: bundle.salt, iterations: bundle.iterations },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    return { payload: await decryptWithKey(key, bundle), key, bundleId: bundle.id };
  };

  const openAuthDatabase = () => new Promise((resolve, reject) => {
    const request = indexedDB.open(AUTH_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(AUTH_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  const readRememberedAuth = async () => {
    const database = await openAuthDatabase();
    return new Promise((resolve, reject) => {
      const request = database.transaction(AUTH_STORE, 'readonly').objectStore(AUTH_STORE).get('session');
      request.onsuccess = () => { database.close(); resolve(request.result || null); };
      request.onerror = () => { database.close(); reject(request.error); };
    });
  };

  const writeRememberedAuth = async (key, bundleId) => {
    const database = await openAuthDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(AUTH_STORE, 'readwrite');
      transaction.objectStore(AUTH_STORE).put({ key, bundleId, expiresAt: Date.now() + REMEMBER_DURATION }, 'session');
      transaction.oncomplete = () => { database.close(); resolve(); };
      transaction.onerror = () => { database.close(); reject(transaction.error); };
    });
  };

  const clearRememberedAuth = async () => {
    const database = await openAuthDatabase();
    return new Promise((resolve) => {
      const transaction = database.transaction(AUTH_STORE, 'readwrite');
      transaction.objectStore(AUTH_STORE).delete('session');
      transaction.oncomplete = transaction.onerror = () => { database.close(); resolve(); };
    });
  };

  const categoryAliases = { web: 'Web', pwn: 'Pwn', crypto: 'Crypto', src: 'SRC', linux: 'Linux' };
  const topCategory = (doc) => {
    const category = doc.category === '首页' ? '首页' : doc.category.split('/')[0];
    return categoryAliases[category.toLowerCase()] || category;
  };
  const categoryCounts = () => {
    const counts = new Map([['全部', state.payload.documents.length]]);
    for (const doc of state.payload.documents) {
      const category = topCategory(doc);
      counts.set(category, (counts.get(category) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => a[0] === '全部' ? -1 : b[1] - a[1]);
  };

  const renderSidebar = (active = '全部') => {
    categoryNav.innerHTML = categoryCounts().map(([name, count]) => `
      <button class="category-link ${name === active ? 'active' : ''}" type="button" data-category="${escapeHtml(name)}">
        <span>${escapeHtml(name)}</span><span>${count}</span>
      </button>`).join('');
    $('#document-count').textContent = `${state.payload.documents.length} 篇`;
    $('#snippet-library').classList.toggle('active', active === '代码片段');
    $('#file-library').classList.toggle('active', active === '全部文件');
    $('#file-count').textContent = state.payload.attachments.length;
  };

  const card = (doc) => `
    <a class="document-card" href="#/doc/${doc.id}">
      <span class="count-badge">${escapeHtml(doc.category)}</span>
      <strong>${escapeHtml(doc.title)}</strong>
      <p>${escapeHtml(doc.description || '知识库文章')}</p>
    </a>`;

  const renderHome = (selectedCategory = '全部') => {
    renderSidebar(selectedCategory);
    const docs = selectedCategory === '全部'
      ? state.payload.documents
      : state.payload.documents.filter((doc) => topCategory(doc) === selectedCategory);
    const categories = categoryCounts().filter(([name]) => name !== '全部');
    const sortedDocs = [...docs].sort((a, b) => b.updated.localeCompare(a.updated));
    const visibleDocs = selectedCategory === '全部' ? sortedDocs.slice(0, 12) : sortedDocs;
    const latestUpdate = sortedDocs[0]?.updated || '—';
    const categorySection = selectedCategory === '全部' ? `
      <h2 class="section-title">分类浏览</h2>
      <div class="category-grid">${categories.map(([name, count]) => `
        <a class="category-card" href="#/category/${encodeURIComponent(name)}">
          <span class="count-badge">${count} 篇</span><strong>${escapeHtml(name)}</strong>
        </a>`).join('')}</div>` : '';
    content.innerHTML = `
      <section class="hero">
        <h1>${selectedCategory === '全部' ? 'Security Dictionary' : escapeHtml(selectedCategory)}</h1>
        ${selectedCategory === '全部' ? `<p>个人安全知识库</p>
        <div class="knowledge-stats">
          <div><strong>${docs.length}</strong><span>文档</span></div>
          <div><strong>${categories.length}</strong><span>分类</span></div>
          <div><strong>${escapeHtml(latestUpdate)}</strong><span>最近更新</span></div>
        </div>` : `<p>${docs.length} 篇</p>`}
      </section>
      ${categorySection}
      <h2 class="section-title">${selectedCategory === '全部' ? '最近更新' : '全部条目'}</h2>
      <div class="document-grid">${visibleDocs.map(card).join('')}</div>`;
    content.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  };

  const renderDocument = (id, anchor = '') => {
    const doc = state.docsById.get(id);
    if (!doc) return renderNotFound();
    renderSidebar(topCategory(doc));
    content.innerHTML = `
      <article>
        <header class="doc-header">
          <nav class="breadcrumbs"><a href="#/">字典</a><span>/</span><a href="#/category/${encodeURIComponent(topCategory(doc))}">${escapeHtml(doc.category)}</a></nav>
          <h1>${escapeHtml(doc.title)}</h1>
          <div class="doc-meta"><span>更新于 ${escapeHtml(doc.updated)}</span>${doc.difficulty ? `<span class="tag">${escapeHtml(doc.difficulty)}</span>` : ''}${doc.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
        </header>
        <div class="article">${doc.html}</div>
        ${renderRelated(doc)}
      </article>`;
    enableCodeCopy();
    content.focus({ preventScroll: true });
    if (anchor) requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth' }));
    else window.scrollTo({ top: 0 });
  };

  const relatedDocuments = (current) => state.payload.documents
    .filter((doc) => doc.id !== current.id)
    .map((doc) => {
      const sharedTags = doc.tags.filter((tag) => current.tags.includes(tag)).length;
      const sameCategory = topCategory(doc) === topCategory(current) ? 2 : 0;
      return { doc, score: sharedTags * 3 + sameCategory };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || b.doc.updated.localeCompare(a.doc.updated))
    .slice(0, 4)
    .map(({ doc }) => doc);

  function renderRelated(doc) {
    const related = relatedDocuments(doc);
    return related.length ? `<section class="related-section"><h2 class="section-title">关联条目</h2><div class="document-grid">${related.map(card).join('')}</div></section>` : '';
  }

  const collectSnippets = () => {
    if (state.snippets) return state.snippets;
    const parser = new DOMParser();
    const snippets = [];
    for (const doc of state.payload.documents) {
      const parsed = parser.parseFromString(`<main>${doc.html}</main>`, 'text/html');
      for (const code of parsed.querySelectorAll('pre code, pre:not(:has(code))')) {
        const value = code.textContent.trim();
        if (!value) continue;
        const languageClass = [...code.classList].find((name) => name.startsWith('language-'));
        snippets.push({
          index: snippets.length,
          docId: doc.id,
          title: doc.title,
          category: doc.category,
          language: languageClass ? languageClass.slice(9) : 'text',
          code: value
        });
      }
    }
    state.snippets = snippets;
    $('#snippet-count').textContent = snippets.length;
    return snippets;
  };

  const renderSnippetResults = () => {
    const snippets = collectSnippets();
    const query = ($('#snippet-filter')?.value || '').normalize('NFKC').trim().toLowerCase();
    const language = $('#snippet-language')?.value || '';
    const tokens = query.split(/\s+/).filter(Boolean);
    const matches = snippets.filter((snippet) => {
      if (language && snippet.language !== language) return false;
      const haystack = `${snippet.title} ${snippet.category} ${snippet.language} ${snippet.code}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
    const visible = matches.slice(0, 60);
    $('#snippet-summary').textContent = `${matches.length} 个片段${matches.length > visible.length ? `，显示前 ${visible.length} 个` : ''}`;
    $('#snippet-results').innerHTML = visible.length ? visible.map((snippet) => `
      <article class="snippet-card">
        <div class="snippet-head">
          <a class="snippet-source" href="#/doc/${snippet.docId}" title="${escapeHtml(snippet.title)}">${escapeHtml(snippet.title)}</a>
          <div class="snippet-actions"><span class="snippet-language">${escapeHtml(snippet.language)}</span><button class="snippet-copy" type="button" data-snippet-index="${snippet.index}">复制</button></div>
        </div>
        <pre><code>${escapeHtml(snippet.code)}</code></pre>
      </article>`).join('') : '<div class="empty">没有找到匹配片段</div>';
  };

  const renderSnippetLibrary = () => {
    renderSidebar('代码片段');
    const snippets = collectSnippets();
    const languages = [...new Set(snippets.map((snippet) => snippet.language))].sort();
    content.innerHTML = `
      <section class="hero"><h1>Code Vault</h1><p>从全部笔记中自动提取的代码与命令，搜索后可直接复制。</p></section>
      <div class="vault-toolbar">
        <input id="snippet-filter" type="search" placeholder="搜索命令、参数或来源…" autocomplete="off" aria-label="搜索代码片段">
        <select id="snippet-language" aria-label="按语言筛选"><option value="">全部语言</option>${languages.map((language) => `<option value="${escapeHtml(language)}">${escapeHtml(language)}</option>`).join('')}</select>
      </div>
      <p id="snippet-summary" class="snippet-summary"></p>
      <div id="snippet-results" class="snippet-grid"></div>`;
    renderSnippetResults();
    $('#snippet-filter').addEventListener('input', renderSnippetResults);
    $('#snippet-language').addEventListener('change', renderSnippetResults);
    content.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  };

  const renderNotFound = () => {
    renderSidebar();
    content.innerHTML = '<div class="empty"><h1>没有找到这个条目</h1><p><a href="#/">返回字典首页</a></p></div>';
  };

  const enableCodeCopy = () => {
    for (const pre of content.querySelectorAll('.article pre')) {
      const shell = document.createElement('div');
      shell.className = 'code-shell';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'copy-code';
      button.textContent = '复制';
      button.setAttribute('aria-label', '复制这段代码');
      pre.before(shell);
      shell.append(button, pre);
      button.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(pre.innerText);
          button.textContent = '已复制';
          setTimeout(() => { button.textContent = '复制'; }, 1600);
        } catch {
          button.textContent = '复制失败';
        }
      });
    }
  };

  const loadAttachmentBytes = async (attachment) => {
    if (state.attachmentData.has(attachment.id)) return state.attachmentData.get(attachment.id);
    if (!state.key || !attachment.file) throw new Error('文件解密信息无效。');
    const response = await fetch(`./${attachment.file}?v=${encodeURIComponent(state.payload.generatedAt)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('加密文件尚未部署，请稍后重试。');
    const encrypted = new Uint8Array(await response.arrayBuffer());
    if (encrypted.length < 37 || decoder.decode(encrypted.slice(0, 8)) !== FILE_MAGIC) throw new Error('文件格式无效。');
    const plain = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: encrypted.slice(8, 20) },
      state.key,
      encrypted.slice(20)
    ));
    if (plain.length !== attachment.size) throw new Error('文件大小校验失败。');
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', plain))]
      .map((byte) => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== attachment.sha256) throw new Error('文件完整性校验失败。');
    state.attachmentData.set(attachment.id, plain);
    return plain;
  };

  const downloadAttachment = async (id) => {
    const attachment = state.attachmentsById.get(id);
    if (!attachment) return renderNotFound();
    const bytes = await loadAttachmentBytes(attachment);
    const url = URL.createObjectURL(new Blob([bytes], { type: attachment.mime }));
    const link = document.createElement('a');
    link.href = url;
    link.download = attachment.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const formatBytes = (bytes) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  };

  const renderFileCards = () => {
    const query = ($('#file-filter')?.value || '').normalize('NFKC').trim().toLowerCase();
    const files = state.payload.attachments
      .filter((item) => !query || `${item.name} ${item.relativePath} ${item.extension}`.toLowerCase().includes(query))
      .sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'zh-CN'));
    $('#file-summary').textContent = `${files.length} 个文件`;
    $('#file-results').innerHTML = files.length ? files.map((item) => `
      <a class="file-card" href="#/file/${item.id}">
        <span class="count-badge">${escapeHtml(item.extension.toUpperCase())}</span>
        <strong>${escapeHtml(item.name)}</strong>
        <small>${escapeHtml(item.relativePath)} · ${formatBytes(item.size)}</small>
      </a>`).join('') : '<div class="empty">没有找到匹配文件</div>';
  };

  const renderFileLibrary = () => {
    renderSidebar('全部文件');
    content.innerHTML = `
      <section class="hero"><h1>File Library</h1><p>Helpme 中随加密包同步的全部非 Markdown 文件。</p></section>
      <div class="vault-toolbar file-toolbar"><input id="file-filter" type="search" placeholder="搜索文件名、路径或扩展名…" autocomplete="off" aria-label="搜索文件"></div>
      <p id="file-summary" class="snippet-summary"></p>
      <div id="file-results" class="file-grid"></div>`;
    renderFileCards();
    $('#file-filter').addEventListener('input', renderFileCards);
    content.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  };

  const renderFile = async (id) => {
    const attachment = state.attachmentsById.get(id);
    if (!attachment) return renderNotFound();
    renderSidebar('全部文件');
    content.innerHTML = `
      <article>
        <header class="doc-header">
          <nav class="breadcrumbs"><a href="#/files">全部文件</a><span>/</span><span>${escapeHtml(attachment.relativePath)}</span></nav>
          <h1>${escapeHtml(attachment.name)}</h1>
          <div class="doc-meta"><span>${escapeHtml(attachment.extension.toUpperCase())}</span><span>${formatBytes(attachment.size)}</span><span>SHA-256 ${escapeHtml(attachment.sha256.slice(0, 12))}…</span></div>
        </header>
        <div class="file-viewer">
          <div class="file-actions"><div>${escapeHtml(attachment.relativePath)}</div><div>${attachment.text ? `<button type="button" data-copy-file="${attachment.id}">复制全文</button>` : ''} <button type="button" data-download-file="${attachment.id}">下载原文件</button></div></div>
          <div class="binary-file" id="file-load-status">正在解密并校验文件…</div>
        </div>
      </article>`;
    content.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
    try {
      const bytes = await loadAttachmentBytes(attachment);
      if (!location.hash.endsWith(`/file/${id}`) && !location.hash.endsWith(`/attachment/${id}`)) return;
      const status = $('#file-load-status');
      if (!status) return;
      if (attachment.text) status.outerHTML = `<pre class="file-content"><code>${escapeHtml(decoder.decode(bytes))}</code></pre>`;
      else status.textContent = '文件已完成解密与完整性校验，可下载后使用对应应用打开。';
    } catch (error) {
      const status = $('#file-load-status');
      if (status) status.textContent = `文件打开失败：${error.message}`;
    }
  };

  const route = () => {
    if (!state.payload) return;
    const routeValue = location.hash.slice(2) || '';
    if (routeValue.startsWith('doc/')) {
      const [id, query = ''] = routeValue.slice(4).split('?', 2);
      const params = new URLSearchParams(query);
      renderDocument(id, params.get('anchor') || '');
    } else if (routeValue === 'snippets') {
      renderSnippetLibrary();
    } else if (routeValue === 'files') {
      renderFileLibrary();
    } else if (routeValue.startsWith('file/')) {
      renderFile(routeValue.slice('file/'.length));
    } else if (routeValue.startsWith('category/')) {
      renderHome(decodeURIComponent(routeValue.slice('category/'.length)));
    } else if (routeValue.startsWith('attachment/')) {
      renderFile(routeValue.slice('attachment/'.length));
    } else renderHome();
  };

  const runSearch = (query) => {
    const normalized = query.normalize('NFKC').trim().toLowerCase();
    if (!normalized) {
      searchResults.innerHTML = '<div class="empty">输入关键词开始搜索</div>';
      return;
    }
    const tokens = normalized.split(/\s+/).filter(Boolean);
    const matches = state.payload.documents.map((doc) => {
      const title = doc.title.toLowerCase();
      const tags = `${doc.category} ${doc.tags.join(' ')}`.toLowerCase();
      const body = doc.plainText.toLowerCase();
      const score = tokens.reduce((total, token) => total + (title.includes(token) ? 8 : 0) + (tags.includes(token) ? 4 : 0) + (body.includes(token) ? 1 : 0), 0);
      return { doc, score };
    }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 30);
    searchResults.innerHTML = matches.length ? matches.map(({ doc }) => `
      <a class="search-result" href="#/doc/${doc.id}"><strong>${escapeHtml(doc.title)}</strong><span>${escapeHtml(doc.category)} · ${escapeHtml(doc.description)}</span></a>`).join('') : '<div class="empty">没有找到匹配内容</div>';
  };

  const activatePayload = (payload, key) => {
    state.payload = payload;
    state.key = key;
    state.docsById = new Map(payload.documents.map((doc) => [doc.id, doc]));
    state.attachmentsById = new Map(payload.attachments.map((item) => [item.id, item]));
    state.attachmentData = new Map();
    state.snippets = null;
    passwordInput.value = '';
    unlockView.hidden = true;
    appView.hidden = false;
    state.failedAttempts = 0;
    route();
  };

  const unlock = async (event) => {
    event.preventDefault();
    unlockButton.disabled = true;
    unlockButton.textContent = '验证中…';
    unlockStatus.textContent = '';
    try {
      const result = await decrypt(passwordInput.value);
      if (rememberLogin.checked) {
        try { await writeRememberedAuth(result.key, result.bundleId); } catch { /* Private browsing may block IndexedDB. */ }
      } else {
        try { await clearRememberedAuth(); } catch { /* Unlock should still succeed. */ }
      }
      activatePayload(result.payload, result.key);
    } catch (error) {
      state.failedAttempts += 1;
      const wait = Math.min(state.failedAttempts * 900, 5000);
      unlockStatus.textContent = error.name === 'OperationError' ? '密码错误' : error.message;
      await new Promise((resolve) => setTimeout(resolve, wait));
      passwordInput.select();
    } finally {
      unlockButton.disabled = false;
      unlockButton.textContent = '解锁';
    }
  };

  const tryRememberedUnlock = async () => {
    let remembered;
    try { remembered = await readRememberedAuth(); } catch { return; }
    if (!remembered) return;
    const now = Date.now();
    if (remembered.expiresAt <= now || remembered.expiresAt > now + REMEMBER_DURATION + 60000) {
      try { await clearRememberedAuth(); } catch { /* Ignore unavailable storage. */ }
      return;
    }

    unlockButton.disabled = true;
    unlockButton.textContent = '恢复中…';
    try {
      const bundle = await getBundle();
      if (remembered.bundleId !== bundle.id) throw new Error('Knowledge bundle changed.');
      activatePayload(await decryptWithKey(remembered.key, bundle), remembered.key);
    } catch {
      try { await clearRememberedAuth(); } catch { /* Ignore unavailable storage. */ }
      passwordInput.focus();
    } finally {
      unlockButton.disabled = false;
      unlockButton.textContent = '解锁';
    }
  };

  unlockForm.addEventListener('submit', unlock);
  $('#toggle-password').addEventListener('click', (event) => {
    const showing = passwordInput.type === 'text';
    passwordInput.type = showing ? 'password' : 'text';
    event.currentTarget.querySelector('.eye-open').hidden = !showing;
    event.currentTarget.querySelector('.eye-closed').hidden = showing;
    event.currentTarget.setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
    event.currentTarget.setAttribute('aria-pressed', String(!showing));
    passwordInput.focus();
  });
  $('#lock-button').addEventListener('click', async () => {
    try { await clearRememberedAuth(); } catch { /* Reload still clears the decrypted page. */ }
    location.reload();
  });
  $('#snippet-library').addEventListener('click', () => { location.hash = '#/snippets'; });
  $('#file-library').addEventListener('click', () => { location.hash = '#/files'; });
  $('#random-document').addEventListener('click', () => {
    const documents = state.payload?.documents || [];
    if (!documents.length) return;
    const currentId = location.hash.startsWith('#/doc/') ? location.hash.slice(6).split('?')[0] : '';
    const choices = documents.filter((doc) => doc.id !== currentId);
    const selected = choices[Math.floor(Math.random() * choices.length)] || documents[0];
    location.hash = `#/doc/${selected.id}`;
  });
  const openSearch = () => {
    searchDialog.showModal();
    searchInput.value = '';
    runSearch('');
    setTimeout(() => searchInput.focus(), 0);
  };
  $('#open-search').addEventListener('click', openSearch);
  $('#close-search').addEventListener('click', () => searchDialog.close());
  searchInput.addEventListener('input', () => runSearch(searchInput.value));
  searchResults.addEventListener('click', () => searchDialog.close());
  categoryNav.addEventListener('click', (event) => {
    const button = event.target.closest('[data-category]');
    if (button) location.hash = button.dataset.category === '全部' ? '#/' : `#/category/${encodeURIComponent(button.dataset.category)}`;
  });
  content.addEventListener('click', async (event) => {
    const fileCopy = event.target.closest('[data-copy-file]');
    if (fileCopy) {
      const attachment = state.attachmentsById.get(fileCopy.dataset.copyFile);
      if (!attachment?.text) return;
      try {
        await navigator.clipboard.writeText(decoder.decode(await loadAttachmentBytes(attachment)));
        fileCopy.textContent = '已复制';
        setTimeout(() => { fileCopy.textContent = '复制全文'; }, 1600);
      } catch {
        fileCopy.textContent = '复制失败';
      }
      return;
    }
    const fileDownload = event.target.closest('[data-download-file]');
    if (fileDownload) {
      fileDownload.disabled = true;
      const originalLabel = fileDownload.textContent;
      fileDownload.textContent = '准备中…';
      try {
        await downloadAttachment(fileDownload.dataset.downloadFile);
      } catch {
        fileDownload.textContent = '下载失败';
        setTimeout(() => { fileDownload.textContent = originalLabel; }, 1600);
      } finally {
        fileDownload.disabled = false;
        if (fileDownload.textContent === '准备中…') fileDownload.textContent = originalLabel;
      }
      return;
    }
    const button = event.target.closest('[data-snippet-index]');
    if (!button) return;
    const snippet = state.snippets?.[Number(button.dataset.snippetIndex)];
    if (!snippet) return;
    try {
      await navigator.clipboard.writeText(snippet.code);
      button.textContent = '已复制';
      setTimeout(() => { button.textContent = '复制'; }, 1600);
    } catch {
      button.textContent = '复制失败';
    }
  });
  window.addEventListener('keydown', (event) => {
    const isShortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
    const isSlash = event.key === '/' && !/^(?:INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if (!state.payload || (!isShortcut && !isSlash)) return;
    event.preventDefault();
    if (!searchDialog.open) openSearch();
  });
  window.addEventListener('hashchange', route);
  tryRememberedUnlock();
})();
