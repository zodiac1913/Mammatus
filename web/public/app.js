// ============================================================
// Mammatus Cloud - Frontend Application
// ============================================================

const API = '';
let token = localStorage.getItem('mammatus_token');
let currentUser = null;
let currentParentId = null;
let breadcrumb = [{ id: null, name: 'Files' }];
let editorInstance = null;

// ============================================================
// API Helper
// ============================================================

async function api(path, options = {}) {
  const headers = { ...options.headers };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }

  const res = await fetch(`${API}${path}`, { ...options, headers });
  const data = await res.json();

  if (!res.ok) {
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

// ============================================================
// Auth
// ============================================================

function showLogin() {
  document.getElementById('login-form').style.display = '';
  document.getElementById('register-form').style.display = 'none';
  document.getElementById('auth-error').style.display = 'none';
}

function showRegister() {
  document.getElementById('login-form').style.display = 'none';
  document.getElementById('register-form').style.display = '';
  document.getElementById('auth-error').style.display = 'none';
}

function showAuthError(msg) {
  const el = document.getElementById('auth-error');
  el.textContent = msg;
  el.style.display = '';
}

async function handleLogin(e) {
  e.preventDefault();
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: {
        email: document.getElementById('login-email').value,
        password: document.getElementById('login-password').value,
      },
    });
    token = data.token;
    currentUser = data.user;
    localStorage.setItem('mammatus_token', token);
    showApp();
  } catch (err) {
    showAuthError(err.message);
  }
}

async function handleRegister(e) {
  e.preventDefault();
  try {
    const data = await api('/api/auth/register', {
      method: 'POST',
      body: {
        username: document.getElementById('reg-username').value,
        email: document.getElementById('reg-email').value,
        password: document.getElementById('reg-password').value,
      },
    });
    token = data.token;
    currentUser = data.user;
    localStorage.setItem('mammatus_token', token);
    showApp();
  } catch (err) {
    showAuthError(err.message);
  }
}

function logout() {
  token = null;
  currentUser = null;
  localStorage.removeItem('mammatus_token');
  document.getElementById('main-screen').style.display = 'none';
  document.getElementById('admin-screen').style.display = 'none';
  document.getElementById('editor-screen').style.display = 'none';
  document.getElementById('auth-screen').style.display = '';
}

// ============================================================
// App Init
// ============================================================

async function showApp() {
  document.getElementById('auth-screen').style.display = 'none';
  document.getElementById('admin-screen').style.display = 'none';
  document.getElementById('editor-screen').style.display = 'none';
  document.getElementById('main-screen').style.display = '';

  if (!currentUser) {
    try {
      const data = await api('/api/auth/me');
      currentUser = data.user;
    } catch {
      logout();
      return;
    }
  }

  document.getElementById('user-info').textContent = `${currentUser.username}`;
  document.getElementById('admin-btn').style.display = currentUser.is_admin ? '' : 'none';

  loadFiles();
}

// ============================================================
// Files
// ============================================================

function showFiles() {
  document.getElementById('admin-screen').style.display = 'none';
  document.getElementById('editor-screen').style.display = 'none';
  document.getElementById('main-screen').style.display = '';
  loadFiles();
}

async function loadFiles() {
  const params = currentParentId ? `?parent_id=${currentParentId}` : '';
  const data = await api(`/api/files${params}`);
  renderFiles(data.files);
  renderBreadcrumb();
}

function renderBreadcrumb() {
  const el = document.getElementById('breadcrumb');
  el.innerHTML = breadcrumb
    .map((item, i) => {
      if (i === breadcrumb.length - 1) {
        return `<span>${item.name}</span>`;
      }
      return `<a href="#" onclick="navigateBreadcrumb(${i})">${item.name}</a> /`;
    })
    .join(' ');
}

function navigateBreadcrumb(index) {
  breadcrumb = breadcrumb.slice(0, index + 1);
  currentParentId = breadcrumb[breadcrumb.length - 1].id;
  loadFiles();
}

function renderFiles(files) {
  const el = document.getElementById('file-list');

  if (files.length === 0) {
    el.innerHTML = `
      <div class="empty-state">
        <div class="icon">📂</div>
        <p>No files yet. Upload something or create a folder.</p>
      </div>
    `;
    return;
  }

  el.innerHTML = files
    .map(
      (f) => `
    <div class="file-item" ondblclick="${f.is_directory ? `openFolder('${f.id}', '${f.name}')` : `openFile('${f.id}', '${f.name}', '${f.mime_type}')`}">
      <span class="icon">${f.is_directory ? '📁' : getFileIcon(f.mime_type)}</span>
      <span class="name">${f.name}</span>
      <span class="meta">${f.is_directory ? '' : formatSize(f.size)}</span>
      <span class="actions">
        ${!f.is_directory ? `<button onclick="downloadFile('${f.id}', event)">⬇️</button>` : ''}
        ${!f.is_directory && isEditable(f.mime_type, f.name) ? `<button onclick="openFile('${f.id}', '${f.name}', '${f.mime_type}'); event.stopPropagation();">✏️</button>` : ''}
        <button onclick="deleteItem('${f.id}', event)">🗑️</button>
      </span>
    </div>
  `
    )
    .join('');
}

function getFileIcon(mimeType) {
  if (!mimeType) return '📄';
  if (mimeType.startsWith('image/')) return '🖼️';
  if (mimeType.includes('spreadsheet') || mimeType.includes('excel')) return '📊';
  if (mimeType.includes('presentation') || mimeType.includes('powerpoint')) return '📽️';
  if (mimeType.includes('document') || mimeType.includes('word')) return '📝';
  if (mimeType.includes('pdf')) return '📕';
  if (mimeType.includes('text')) return '📄';
  return '📄';
}

function formatSize(bytes) {
  if (!bytes || bytes === 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let size = bytes;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i++;
  }
  return `${size.toFixed(i > 0 ? 1 : 0)} ${units[i]}`;
}

// Check if a file can be edited in OnlyOffice
function isEditable(mimeType, filename) {
  const ext = filename.split('.').pop()?.toLowerCase();
  return isOfficeFile(ext) || isTextFile(ext);
}

function isOfficeFile(ext) {
  const officeExtensions = [
    'docx', 'doc', 'odt', 'rtf',
    'xlsx', 'xls', 'ods', 'csv',
    'pptx', 'ppt', 'odp',
  ];
  return officeExtensions.includes(ext);
}

function isTextFile(ext) {
  const textExtensions = [
    'txt', 'md', 'markdown', 'json', 'xml', 'yaml', 'yml',
    'html', 'htm', 'css', 'js', 'ts', 'py', 'sh', 'bash',
    'conf', 'cfg', 'ini', 'toml', 'env', 'log',
    'c', 'h', 'cpp', 'java', 'rs', 'go', 'zig',
  ];
  return textExtensions.includes(ext);
}

function openFolder(id, name) {
  breadcrumb.push({ id, name });
  currentParentId = id;
  loadFiles();
}

async function openFile(id, name, mimeType) {
  const ext = name.split('.').pop()?.toLowerCase();

  if (isTextFile(ext)) {
    // Use built-in text editor
    await openTextEditor(id, name);
    return;
  }

  if (isOfficeFile(ext)) {
    // Use OnlyOffice
    await openOnlyOffice(id, name);
    return;
  }

  // Fallback: download
  downloadFile(id);
}

async function openTextEditor(id, name) {
  try {
    // Fetch file content
    const response = await fetch(`${API}/api/files/${id}/download`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    const content = await response.text();

    // Show editor screen
    document.getElementById('main-screen').style.display = 'none';
    document.getElementById('editor-screen').style.display = '';
    document.getElementById('editor-filename').textContent = name;

    // Create a textarea-based editor
    const editorEl = document.getElementById('onlyoffice-editor');
    editorEl.innerHTML = `
      <div class="text-editor-container">
        <div class="text-editor-toolbar">
          <button onclick="saveTextFile('${id}')" class="save-btn">💾 Save</button>
          <span class="text-editor-status" id="text-editor-status">Ready</span>
        </div>
        <textarea id="text-editor-content" spellcheck="false">${escapeHtml(content)}</textarea>
      </div>
    `;

    // Auto-save on Ctrl+S
    document.getElementById('text-editor-content').addEventListener('keydown', function(e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        saveTextFile(id);
      }
    });
  } catch (err) {
    alert('Failed to open file: ' + err.message);
  }
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

async function saveTextFile(fileId) {
  const content = document.getElementById('text-editor-content').value;
  const statusEl = document.getElementById('text-editor-status');
  statusEl.textContent = 'Saving...';

  try {
    const blob = new Blob([content], { type: 'text/plain' });
    const formData = new FormData();

    // Get file info to know the filename
    const filename = document.getElementById('editor-filename').textContent;
    formData.append('file', blob, filename);
    if (currentParentId) {
      formData.append('parent_id', currentParentId);
    }

    await api('/api/files/upload', {
      method: 'POST',
      body: formData,
    });

    statusEl.textContent = 'Saved ✓';
    setTimeout(() => { statusEl.textContent = 'Ready'; }, 2000);
  } catch (err) {
    statusEl.textContent = 'Save failed!';
    alert('Failed to save: ' + err.message);
  }
}

async function openOnlyOffice(id, name) {
  try {
    const data = await api(`/wopi/session/${id}`, { method: 'POST' });

    // Load OnlyOffice editor API script if not already loaded
    await loadOnlyOfficeScript(data.onlyofficeUrl);

    // Show editor screen
    document.getElementById('main-screen').style.display = 'none';
    document.getElementById('editor-screen').style.display = '';
    document.getElementById('editor-filename').textContent = name;

    // Clear previous editor
    document.getElementById('onlyoffice-editor').innerHTML = '';

    // Create the editor
    editorInstance = new DocsAPI.DocEditor('onlyoffice-editor', data.config);
  } catch (err) {
    alert('Failed to open editor: ' + err.message);
  }
}

function loadOnlyOfficeScript(onlyofficeUrl) {
  return new Promise((resolve, reject) => {
    if (window.DocsAPI) {
      resolve();
      return;
    }

    const script = document.createElement('script');
    // Load via our proxy (OnlyOffice nginx at port 80 serves this)
    script.src = `/web-apps/apps/api/documents/api.js`;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Failed to load OnlyOffice editor'));
    document.head.appendChild(script);
  });
}

function closeEditor() {
  if (editorInstance) {
    try {
      editorInstance.destroyEditor();
    } catch (e) {
      // Editor may already be destroyed
    }
    editorInstance = null;
  }
  document.getElementById('onlyoffice-editor').innerHTML = '';
  document.getElementById('editor-screen').style.display = 'none';
  document.getElementById('main-screen').style.display = '';
  loadFiles(); // Refresh file list (size may have changed)
}

async function createFolder() {
  const name = prompt('Folder name:');
  if (!name) return;

  try {
    await api('/api/files/mkdir', {
      method: 'POST',
      body: { name, parent_id: currentParentId },
    });
    loadFiles();
  } catch (err) {
    alert('Failed to create folder: ' + err.message);
  }
}

async function uploadFile(e) {
  const files = e.target.files;
  if (!files.length) return;

  for (const file of files) {
    const formData = new FormData();
    formData.append('file', file);
    if (currentParentId) {
      formData.append('parent_id', currentParentId);
    }

    try {
      await api('/api/files/upload', {
        method: 'POST',
        body: formData,
      });
    } catch (err) {
      alert(`Failed to upload ${file.name}: ${err.message}`);
    }
  }

  e.target.value = '';
  loadFiles();
}

function downloadFile(id, event) {
  if (event) event.stopPropagation();
  window.open(`${API}/api/files/${id}/download`, '_blank');
}

async function deleteItem(id, event) {
  if (event) event.stopPropagation();
  if (!confirm('Delete this item?')) return;

  try {
    await api(`/api/files/${id}`, { method: 'DELETE' });
    loadFiles();
  } catch (err) {
    alert('Failed to delete: ' + err.message);
  }
}

// ============================================================
// Admin
// ============================================================

async function showAdmin() {
  document.getElementById('main-screen').style.display = 'none';
  document.getElementById('admin-screen').style.display = '';
  await loadAdminData();
}

async function loadAdminData() {
  const [settingsData, usersData] = await Promise.all([
    api('/api/admin/settings'),
    api('/api/admin/users'),
  ]);

  document.getElementById('allow-reg-toggle').checked =
    settingsData.settings.allow_registration === 'true';

  renderUsersList(usersData.users);
}

function renderUsersList(users) {
  const el = document.getElementById('users-list');
  el.innerHTML = users
    .map(
      (u) => `
    <div class="user-row">
      <div class="user-info-admin">
        <strong>${u.username}</strong>
        <span class="user-email">${u.email}</span>
      </div>
      <div class="badges">
        ${u.is_admin ? '<span class="badge admin">Admin</span>' : ''}
        ${!u.is_active ? '<span class="badge inactive">Inactive</span>' : ''}
      </div>
      <div>
        ${u.id !== currentUser.id ? `
          <button onclick="toggleUserActive('${u.id}', ${!u.is_active})">${u.is_active ? 'Deactivate' : 'Activate'}</button>
          <button onclick="toggleUserAdmin('${u.id}', ${!u.is_admin})">${u.is_admin ? 'Remove Admin' : 'Make Admin'}</button>
          <button onclick="deleteUser('${u.id}')">Delete</button>
        ` : '(you)'}
      </div>
    </div>
  `
    )
    .join('');
}

async function toggleRegistration() {
  const checked = document.getElementById('allow-reg-toggle').checked;
  await api('/api/admin/settings/allow_registration', {
    method: 'PUT',
    body: { value: checked ? 'true' : 'false' },
  });
}

async function toggleUserActive(userId, active) {
  await api(`/api/admin/users/${userId}`, {
    method: 'PATCH',
    body: { is_active: active },
  });
  loadAdminData();
}

async function toggleUserAdmin(userId, admin) {
  await api(`/api/admin/users/${userId}`, {
    method: 'PATCH',
    body: { is_admin: admin },
  });
  loadAdminData();
}

async function deleteUser(userId) {
  if (!confirm('Delete this user? This cannot be undone.')) return;
  await api(`/api/admin/users/${userId}`, { method: 'DELETE' });
  loadAdminData();
}

function showCreateUser() {
  document.getElementById('create-user-form').style.display = '';
}

function hideCreateUser() {
  document.getElementById('create-user-form').style.display = 'none';
}

async function createUser(e) {
  e.preventDefault();
  try {
    await api('/api/admin/users', {
      method: 'POST',
      body: {
        username: document.getElementById('new-user-username').value,
        email: document.getElementById('new-user-email').value,
        password: document.getElementById('new-user-password').value,
        is_admin: document.getElementById('new-user-admin').checked,
      },
    });
    hideCreateUser();
    loadAdminData();
  } catch (err) {
    alert('Failed to create user: ' + err.message);
  }
}

// ============================================================
// Init
// ============================================================

if (token) {
  showApp();
} else {
  document.getElementById('auth-screen').style.display = '';
}
