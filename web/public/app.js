// ============================================================
// Mammatus Cloud - Frontend Application
// ============================================================

// Background images — fetched dynamically from the server so you can just
// drop new images into web/public/assets/ and they'll be picked up automatically
let _cachedBackgrounds = null;

async function _getBackgrounds() {
  if (_cachedBackgrounds) return _cachedBackgrounds;
  try {
    const res = await fetch('/api/backgrounds');
    const data = await res.json();
    if (data.backgrounds && data.backgrounds.length > 0) {
      _cachedBackgrounds = data.backgrounds;
      return _cachedBackgrounds;
    }
  } catch (e) {
    // fall through to default
  }
  // Fallback if the endpoint fails
  _cachedBackgrounds = [
    '/assets/MammatusDavidLion.png',
    '/assets/SleepingInTheStorm.png',
    '/assets/SleepingInTheStorm2.png',
    '/assets/Noah.png',
    '/assets/JonahAndWhale.png'
  ];
  return _cachedBackgrounds;
}

async function _applyRandomBackground() {
  try {
    const backgrounds = await _getBackgrounds();
    const pick = backgrounds[Math.floor(Math.random() * backgrounds.length)];
    document.documentElement.style.setProperty('--bg-image', `url('${pick}')`);
  } catch (e) {
    // ignore
  }
}

// Apply on script load and when pages are shown
_applyRandomBackground();
window.addEventListener('pageshow', _applyRandomBackground);

const API = "";
let token = localStorage.getItem("mammatus_token");
let currentUser = null;
let currentParentId = null;
let breadcrumb = [{ id: null, name: "Files" }];
let editorInstance = null;
let currentPage = "dashboard";
let currentViewingFileId = null;

// ============================================================
// API Helper
// ============================================================

async function api(path, options = {}) {
  const headers = { ...options.headers };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  if (options.body && !(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(options.body);
  }

  const res = await fetch(`${API}${path}`, { ...options, headers });
  const data = await res.json();

  if (!res.ok) {
    throw new Error(data.error || "Request failed");
  }
  return data;
}

// ============================================================
// Navigation
// ============================================================

const VIEW_TITLES = {
  auth: "Sign in",
  dashboard: "Dashboard",
  files: "Files",
  public: "Public files",
  shared: "Shared with me",
  admin: "Admin",
};
let viewShown = false;

// Shows exactly one view ("auth" or a page name) inside the single <main>.
// Updates header visibility, nav state, document title, and (after the first
// view) moves focus to the view's <h1> so assistive tech announces the change.
function setView(name) {
  const isAuth = name === "auth";
  const view = document.getElementById(isAuth ? "auth-screen" : `page-${name}`);

  document.getElementById("auth-screen").style.display = isAuth ? "" : "none";
  document.querySelectorAll(".page").forEach((p) => (p.style.display = "none"));
  if (!isAuth) view.style.display = "block";
  document.getElementById("app-header").classList.toggle("d-none", isAuth);

  document.querySelectorAll(".nav-link").forEach((l) => {
    const active = l.dataset.page === name;
    l.classList.toggle("active", active);
    if (active) l.setAttribute("aria-current", "page");
    else l.removeAttribute("aria-current");
  });

  document.title = `${VIEW_TITLES[name]} – Mammatus`;

  // The one <h1> names the current view (Tzedek/WCAG: a single level-1 heading).
  const h1 = document.getElementById("view-title");
  h1.textContent = VIEW_TITLES[name];
  if (viewShown) h1.focus({ preventScroll: true });
  viewShown = true;
}

// Skip link: send focus to the right place for the current login state.
// Logged out -> first field of the visible sign-in/register form.
// Logged in  -> the active page's content container (next Tab enters it).
function skipToMain(e) {
  e.preventDefault();
  let target;
  if (token && currentUser) {
    target = document.getElementById(`page-${currentPage}`);
    target.setAttribute("tabindex", "-1");
  } else {
    const registering =
      document.getElementById("register-form").style.display !== "none";
    target = document.getElementById(registering ? "reg-username" : "login-email");
  }
  target.focus();
  target.scrollIntoView({ block: "nearest" });
}

function navigateTo(page) {
  currentPage = page;
  localStorage.setItem("mammatus_page", page);
  setView(page);

  // Load page data
  if (page === "dashboard") loadDashboard();
  if (page === "files") loadFiles();
  if (page === "files" || page === "dashboard") loadStorageInfo();
  if (page === "admin") loadAdminData();
  if (page === "public") loadPublicFiles();
  if (page === "shared") loadSharedFiles();
}

// ============================================================
// Auth
// ============================================================

function showLogin() {
  document.getElementById("login-form").style.display = "";
  document.getElementById("register-form").style.display = "none";
  document.getElementById("auth-error").style.display = "none";
  hideLoginError();
}

function showRegister() {
  document.getElementById("login-form").style.display = "none";
  document.getElementById("register-form").style.display = "";
  document.getElementById("auth-error").style.display = "none";
  hideLoginError();
}

function showAuthError(msg) {
  const el = document.getElementById("auth-error");
  el.textContent = msg;
  el.style.display = "";
}

// Toggle the inline login error (#login-error uses Bootstrap's d-none to hide).
// Also drives aria-invalid on the inputs for screen-reader users.
function showLoginError(msg) {
  const el = document.getElementById("login-error");
  if (el) {
    if (msg) el.textContent = msg;
    el.classList.remove("d-none");
  }
  const email = document.getElementById("login-email");
  const pw = document.getElementById("login-password");
  if (email) email.setAttribute("aria-invalid", "true");
  if (pw) pw.setAttribute("aria-invalid", "true");
}

function hideLoginError() {
  const el = document.getElementById("login-error");
  if (el) el.classList.add("d-none");
  const email = document.getElementById("login-email");
  const pw = document.getElementById("login-password");
  if (email) email.setAttribute("aria-invalid", "false");
  if (pw) pw.setAttribute("aria-invalid", "false");
}

// Enter-key handler for the login inputs. Only attempts login once a
// password has been entered (so Enter in an empty field does nothing).
function maybeLogin() {
  const pw = document.getElementById("login-password").value;
  if (pw && pw.length > 0) handleLogin();
}

async function handleLogin() {
  // Clear any previous error before attempting
  hideLoginError();

  const emailVal = document.getElementById("login-email").value.trim();
  const pwVal = document.getElementById("login-password").value;

  // Basic presence check (API-driven, no HTML form validation)
  if (!emailVal || !pwVal) {
    showLoginError("Please enter your username/email and password.");
    return;
  }

  try {
    const data = await api("/api/auth/login", {
      method: "POST",
      body: { email: emailVal, password: pwVal },
    });
    token = data.token;
    currentUser = data.user;
    localStorage.setItem("mammatus_token", token);
    hideLoginError();
    showApp();
  } catch (err) {
    // Invalid credentials or server error — show inline error
    showLoginError("Bad Username or Password.");
  }
}

async function handleRegister() {
  const username = document.getElementById("reg-username").value.trim();
  const email = document.getElementById("reg-email").value.trim();
  const password = document.getElementById("reg-password").value;

  if (!username || !email || !password) {
    showAuthError("Please fill in username, email, and password.");
    return;
  }
  if (password.length < 8) {
    showAuthError("Password must be at least 8 characters.");
    return;
  }

  try {
    const data = await api("/api/auth/register", {
      method: "POST",
      body: { username, email, password },
    });
    token = data.token;
    currentUser = data.user;
    localStorage.setItem("mammatus_token", token);
    showApp();
  } catch (err) {
    showAuthError(err.message);
  }
}

function logout() {
  token = null;
  currentUser = null;
  localStorage.removeItem("mammatus_token");
  localStorage.removeItem("mammatus_page");
  if (chatInterval) {
    clearInterval(chatInterval);
    chatInterval = null;
  }
  setView("auth");
}

// ============================================================
// App Init
// ============================================================

async function showApp() {
  document.getElementById("auth-screen").style.display = "none";

  if (!currentUser) {
    try {
      const data = await api("/api/auth/me");
      currentUser = data.user;
    } catch {
      logout();
      return;
    }
  }

  document.getElementById("user-info").textContent = currentUser.username;
  // Accessible name must start with the visible text (the username), WCAG 2.5.3.
  const userMenuBtn = document.getElementById("user-menu-btn");
  userMenuBtn.setAttribute("aria-label", `${currentUser.username}: User menu`);
  userMenuBtn.title = `${currentUser.username}: User menu`;
  document.getElementById("nav-admin").style.display = currentUser.is_admin
    ? ""
    : "none";
  document.getElementById("dropdown-admin").style.display = currentUser.is_admin
    ? ""
    : "none";

  initDragDrop();
  let savedPage = localStorage.getItem("mammatus_page") || "dashboard";
  // Non-admins can't go to admin page
  if (savedPage === "admin" && !currentUser.is_admin) {
    savedPage = "dashboard";
  }
  navigateTo(savedPage);
}

// ============================================================
// Dashboard
// ============================================================

async function loadDashboard() {
  try {
    const data = await api("/api/files?recent=true");
    renderRecentFiles(data.files);
  } catch (err) {
    console.error("Failed to load dashboard:", err);
  }
  loadWeather();
  loadStorageInfo();
  loadCalendar();
  loadAnnouncements();
  loadChat();
  startChatPolling();
}

function renderRecentFiles(files) {
  const el = document.getElementById("recent-files");

  if (!files || files.length === 0) {
    el.innerHTML =
      '<p class="widget-placeholder">No files yet. Go to Files to upload some.</p>';
    return;
  }

  // Show last 10 files
  const recent = files.slice(0, 10);
  el.innerHTML = recent
    .map(
      (f) => `
    <div class="recent-file-item" ondblclick="${f.is_directory ? "" : `openFile('${f.id}', ${jsArg(f.name)}, ${jsArg(f.mime_type)})`}">
      <span class="icon">${f.is_directory ? "📁" : getFileIcon(f.mime_type)}</span>
      <span class="name">${esc(f.name)}</span>
      <span class="meta">${timeAgo(f.updated_at)}</span>
    </div>
  `,
    )
    .join("");
}

function timeAgo(dateStr) {
  const date = new Date(dateStr);
  const now = new Date();
  const seconds = Math.floor((now - date) / 1000);

  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return date.toLocaleDateString();
}

// ============================================================
// Files
// ============================================================

function renderBreadcrumb() {
  const el = document.getElementById("breadcrumb");
  el.innerHTML = breadcrumb
    .map((item, i) => {
      if (i === breadcrumb.length - 1) {
        return `<span>${esc(item.name)}</span>`;
      }
      return `<a href="#" onclick="navigateBreadcrumb(${i})">${esc(item.name)}</a> /`;
    })
    .join(" ");
}

function navigateBreadcrumb(index) {
  breadcrumb = breadcrumb.slice(0, index + 1);
  currentParentId = breadcrumb[breadcrumb.length - 1].id;
  loadFiles();
}

let allFiles = []; // Store all files for filtering
let currentSort = { field: "name", asc: true };

async function loadFiles() {
  try {
    const params = currentParentId ? `?parent_id=${currentParentId}` : "";
    const data = await api(`/api/files${params}`);
    allFiles = data.files;
    filterFiles();
    renderBreadcrumb();
  } catch (err) {
    console.error("Failed to load files:", err);
    document.getElementById("file-table-body").innerHTML = `
      <tr><td colspan="6" class="empty-state"><p>⚠️ Failed to load files: ${err.message}</p></td></tr>
    `;
  }
}

function filterFiles() {
  const search = (
    document.getElementById("file-search-input")?.value || ""
  ).toLowerCase();
  const typeFilter = document.getElementById("filter-type")?.value || "";
  const modifiedFilter =
    document.getElementById("filter-modified")?.value || "";

  let filtered = [...allFiles];

  // Search filter
  if (search) {
    filtered = filtered.filter((f) => f.name.toLowerCase().includes(search));
  }

  // Type filter
  if (typeFilter) {
    filtered = filtered.filter((f) => {
      if (typeFilter === "folder") return f.is_directory;
      if (typeFilter === "document") return /\.(docx?|odt|rtf)$/i.test(f.name);
      if (typeFilter === "spreadsheet")
        return /\.(xlsx?|ods|csv)$/i.test(f.name);
      if (typeFilter === "presentation") return /\.(pptx?|odp)$/i.test(f.name);
      if (typeFilter === "image") return f.mime_type?.startsWith("image/");
      if (typeFilter === "audio") return f.mime_type?.startsWith("audio/");
      if (typeFilter === "video") return f.mime_type?.startsWith("video/");
      if (typeFilter === "pdf") return /\.pdf$/i.test(f.name);
      if (typeFilter === "text")
        return /\.(txt|md|json|xml|yaml|yml|js|ts|py|sh|conf|html|css)$/i.test(
          f.name,
        );
      return true;
    });
  }

  // Modified filter
  if (modifiedFilter) {
    const now = new Date();
    filtered = filtered.filter((f) => {
      const mod = new Date(f.updated_at);
      const diffMs = now - mod;
      if (modifiedFilter === "today") return diffMs < 86400000;
      if (modifiedFilter === "week") return diffMs < 604800000;
      if (modifiedFilter === "month") return diffMs < 2592000000;
      if (modifiedFilter === "year") return diffMs < 31536000000;
      return true;
    });
  }

  // Sort
  filtered.sort((a, b) => {
    // Folders always first
    if (a.is_directory && !b.is_directory) return -1;
    if (!a.is_directory && b.is_directory) return 1;

    let cmp = 0;
    if (currentSort.field === "name") {
      cmp = a.name.localeCompare(b.name);
    } else if (currentSort.field === "size") {
      cmp = Number(a.size || 0) - Number(b.size || 0);
    } else if (currentSort.field === "modified") {
      cmp = new Date(a.updated_at) - new Date(b.updated_at);
    }
    return currentSort.asc ? cmp : -cmp;
  });

  renderFileTable(filtered);
}

function sortFiles(field) {
  if (currentSort.field === field) {
    currentSort.asc = !currentSort.asc;
  } else {
    currentSort.field = field;
    currentSort.asc = true;
  }
  filterFiles();
}

function getFileTypeLabel(file) {
  if (file.is_directory) return "Folder";
  const ext = (file.name || file.file_name || "")
    .split(".")
    .pop()
    ?.toLowerCase();
  if (["docx", "doc", "odt", "rtf"].includes(ext)) return "Document";
  if (["xlsx", "xls", "ods", "csv"].includes(ext)) return "Spreadsheet";
  if (["pptx", "ppt", "odp"].includes(ext)) return "Presentation";
  if (file.mime_type?.startsWith("image/")) return "Image";
  if (file.mime_type?.startsWith("audio/")) return "Audio";
  if (file.mime_type?.startsWith("video/")) return "Video";
  if (ext === "pdf") return "PDF";
  if (isTextFile(ext)) return "Text";
  return "File";
}

// HTML-escape any value for use as text OR inside a quoted attribute.
function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// A value passed to a JS function from an inline handler: onclick="fn(${jsArg(x)})".
// Gives a quoted JS string literal that is also HTML-attribute-safe. (escapeAttr
// is NOT enough here: the browser decodes &#39; back to ' BEFORE running the JS,
// so a name like  ');alert(1);//  would still break out of the string.)
function jsArg(value) {
  return esc(JSON.stringify(String(value ?? "")));
}

function escapeAttr(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderFileTable(files) {
  const tbody = document.getElementById("file-table-body");

  if (files.length === 0) {
    tbody.innerHTML = `
      <tr><td colspan="6" style="text-align:center;padding:3rem;color:#666">
        <i class="bi bi-folder2-open" style="font-size:2rem;display:block;margin-bottom:0.5rem"></i>
        No files here. Upload or drag and drop.
      </td></tr>
    `;
    return;
  }

  tbody.innerHTML = files
    .map(
      (f) => `
    <tr data-id="${f.id}">
      <td class="col-check"><input type="checkbox" class="file-checkbox" data-id="${f.id}" aria-label="Select ${escapeAttr(f.name)}" onchange="updateBulkActionState()"></td>
      <td class="col-actions">
        <div class="file-actions-cell">
          <button class="action-dropdown-btn" onclick="toggleFileMenu(event, '${f.id}', ${jsArg(f.name)}, ${jsArg(f.mime_type)}, ${f.is_directory ? 'true' : 'false'})" title="Actions">
            <i class="bi bi-arrow-down-square"></i>
          </button>
        </div>
      </td>
      <td class="col-name">
        <div class="file-name-cell" ondblclick="${f.is_directory ? `openFolder('${f.id}', ${jsArg(f.name)})` : `openFile('${f.id}', ${jsArg(f.name)}, ${jsArg(f.mime_type)})`}">
          <span class="file-icon">${f.is_directory ? (f.is_shared ? '<i class="bi bi-folder-symlink" style="color:#9b59b6"></i>' : '<i class="bi bi-folder-fill" style="color:#f0c040"></i>') : f.is_shared ? '<i class="bi bi-file-earmark-arrow-down" style="color:#9b59b6"></i>' : getFileIconHtml(f)}</span>
          <span class="file-label">${esc(f.name)}</span>
        </div>
      </td>
      <td class="col-type">${getFileTypeLabel(f)}</td>
      <td class="col-size">${f.is_directory ? (f.folder_size ? formatSize(f.folder_size) : "—") : formatSize(f.size)}</td>
      <td class="col-modified">${timeAgo(f.updated_at)}</td>
    </tr>
  `,
    )
    .join("");
}

function getFileIconHtml(f) {
  const mime = f.mime_type || "";
  const ext = f.name.split(".").pop()?.toLowerCase();
  if (mime.startsWith("image/"))
    return '<i class="bi bi-file-earmark-image" style="color:#9b59b6"></i>';
  if (mime.startsWith("audio/"))
    return '<i class="bi bi-file-earmark-music" style="color:#1abc9c"></i>';
  if (mime.startsWith("video/"))
    return '<i class="bi bi-file-earmark-play" style="color:#e74c3c"></i>';
  if (["docx", "doc", "odt", "rtf"].includes(ext))
    return '<i class="bi bi-file-earmark-word" style="color:#2980b9"></i>';
  if (["xlsx", "xls", "ods", "csv"].includes(ext))
    return '<i class="bi bi-file-earmark-spreadsheet" style="color:#27ae60"></i>';
  if (["pptx", "ppt", "odp"].includes(ext))
    return '<i class="bi bi-file-earmark-slides" style="color:#e67e22"></i>';
  if (ext === "pdf")
    return '<i class="bi bi-file-earmark-pdf" style="color:#c0392b"></i>';
  if (isTextFile(ext))
    return '<i class="bi bi-file-earmark-code" style="color:#3498db"></i>';
  return '<i class="bi bi-file-earmark" style="color:#888"></i>';
}

function toggleSelectAll() {
  const checked = document.getElementById("select-all-files").checked;
  document.querySelectorAll(".file-checkbox").forEach((cb) => {
    cb.checked = checked;
  });
  updateBulkActionState();
}

function updateBulkActionState() {
  const checked = document.querySelectorAll('.file-checkbox:checked');
  const hasSelection = checked.length > 0;

  // Hide/show individual action buttons
  document.querySelectorAll('.action-dropdown-btn').forEach(btn => {
    btn.style.display = hasSelection ? 'none' : '';
  });

  // Show/hide bulk action button in header
  const bulkBtn = document.getElementById('bulk-action-btn');
  if (bulkBtn) {
    bulkBtn.style.display = hasSelection ? 'inline-flex' : 'none';
    bulkBtn.innerHTML = `<i class="bi bi-arrow-down-square"></i> Actions (${checked.length})`;
  }
}

function getSelectedFileIds() {
  return Array.from(document.querySelectorAll('.file-checkbox:checked')).map(cb => cb.dataset.id);
}

function showBulkMenu(event) {
  event.stopPropagation();
  closeFileMenu();

  const btn = event.currentTarget;
  const rect = btn.getBoundingClientRect();

  const menu = document.createElement('div');
  menu.className = 'file-context-menu';
  menu.style.visibility = 'hidden';

  const items = [
    { icon: 'bi-folder-symlink', label: 'Move selected', action: bulkMove },
    { icon: 'bi-share', label: 'Share selected', action: bulkShare },
    { icon: 'bi-download', label: 'Download selected', action: bulkDownload },
    { divider: true },
    { icon: 'bi-trash3', label: 'Delete selected', action: bulkDelete, danger: true },
  ];

  menu.innerHTML = items.map(item => {
    if (item.divider) return '<div class="context-menu-divider"></div>';
    return `<div class="context-menu-item${item.danger ? ' danger' : ''}" data-action="${item.label}"><i class="bi ${item.icon}"></i> ${item.label}</div>`;
  }).join('');

  document.body.appendChild(menu);
  activeFileMenu = menu;

  const menuHeight = menu.offsetHeight;
  let top = rect.bottom + 4;
  if (top + menuHeight > window.innerHeight) {
    top = window.innerHeight - menuHeight - 8;
  }
  if (top < 8) top = 8;
  menu.style.top = `${top}px`;
  let left = rect.left;
  if (left + 200 > window.innerWidth) left = window.innerWidth - 210;
  menu.style.left = `${left}px`;
  menu.style.visibility = 'visible';

  menu.querySelectorAll('.context-menu-item[data-action]').forEach(el => {
    el.addEventListener('click', () => {
      const label = el.dataset.action;
      const item = items.find(i => i.label === label);
      if (item?.action) item.action();
      closeFileMenu();
    });
  });
}

async function bulkDelete() {
  const ids = getSelectedFileIds();
  if (!confirm(`Delete ${ids.length} item(s)?`)) return;
  for (const id of ids) {
    try { await api(`/api/files/${id}`, { method: 'DELETE' }); } catch (e) {}
  }
  loadFiles();
  showNotification(`${ids.length} item(s) deleted`, 'success');
}

// Download every selected item as one zip (even a single item).
// First asks for the zip name (pre-filled with a generated one), then the
// server builds the zip and we save the returned blob under that name.
function bulkDownload() {
  const ids = getSelectedFileIds();
  if (ids.length === 0) return;
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const generated = `Mammatus-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  showZipNameDialog(ids.length, generated, (name) => downloadZip(ids, name));
}

// Accessible name prompt: labelled dialog, focus moves in and comes back,
// Enter downloads, Escape cancels.
function showZipNameDialog(count, generated, onConfirm) {
  document.getElementById("zip-name-modal")?.remove();
  const opener = document.activeElement;
  const modal = document.createElement("div");
  modal.id = "zip-name-modal";
  modal.className = "modal-overlay";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "zip-name-title");
  modal.setAttribute("aria-describedby", "zip-name-help");
  modal.innerHTML = `
    <div class="modal-box">
      <h2 id="zip-name-title"><i class="bi bi-file-earmark-zip" aria-hidden="true"></i> Download ${count} item(s) as zip</h2>
      <label for="zip-name-input">Zip file name</label>
      <div style="display:flex;align-items:center;gap:0.25rem">
        <input type="text" id="zip-name-input" value="${escapeAttr(generated)}" aria-describedby="zip-name-help" style="flex:1">
        <span aria-hidden="true">.zip</span>
      </div>
      <small id="zip-name-help" style="color:#ccc">Keep the generated name or type your own. ".zip" is added for you.</small>
      <div style="display:flex;gap:0.5rem;margin-top:1rem">
        <sml-reactive-button id="zip-name-ok" class="btn btn-MidnightBlue" data-icon="bi bi-download"
          data-text="Download" title="Download: save the zip" aria-label="Download: save the zip"></sml-reactive-button>
        <sml-reactive-button id="zip-name-cancel" class="btn btn-secondary" data-icon="bi bi-x-lg"
          data-text="Cancel" title="Cancel: close without downloading" aria-label="Cancel: close without downloading"></sml-reactive-button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  const input = modal.querySelector("#zip-name-input");
  const close = () => {
    modal.remove();
    if (opener && typeof opener.focus === "function") opener.focus();
  };
  const confirm = () => {
    const name = cleanZipName(input.value) || generated;
    close();
    onConfirm(`${name}.zip`);
  };
  modal.querySelector("#zip-name-ok").addEventListener("click", confirm);
  modal.querySelector("#zip-name-cancel").addEventListener("click", close);
  modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
  modal.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Enter" && e.target === input) { e.preventDefault(); confirm(); }
  });
  input.focus();
  input.select();
}

// Strip characters that are invalid in file names (Windows is the strictest)
// and a trailing ".zip" the user may have typed (we add it back once).
function cleanZipName(raw) {
  return String(raw || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .replace(/\.zip$/i, "")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 200);
}

// File name from a Content-Disposition header (prefers the UTF-8 filename*).
function filenameFromDisposition(header, fallback) {
  if (!header) return fallback;
  const star = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) {
    try { return decodeURIComponent(star[1]); } catch { /* fall through */ }
  }
  return header.match(/filename="([^"]+)"/i)?.[1] || fallback;
}

// Download something that needs the Authorization header (window.open can't
// send one). Shows progress while the server builds it and while it arrives,
// then saves it. `name` overrides the server's file name; `label` is shown
// in the progress bar.
async function downloadAuthed(url, { method = 'GET', body, name, label } = {}) {
  showUploadProgress(`Preparing ${label || name || 'download'}`, null);
  try {
    const headers = { Authorization: `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);

    const finalName = name || filenameFromDisposition(res.headers.get('Content-Disposition'), 'download');
    const total = Number(res.headers.get('Content-Length')) || 0;
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    let lastPct = -1;
    showUploadProgress(`Downloading ${finalName}`, total ? 0 : null);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (total) {
        const pct = Math.min(100, Math.round((received / total) * 100));
        if (pct !== lastPct) { showUploadProgress(`Downloading ${finalName}`, pct); lastPct = pct; }
      }
    }
    hideUploadProgress();
    const blob = new Blob(chunks, { type: res.headers.get('Content-Type') || 'application/octet-stream' });
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = finalName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
    showNotification(`Downloaded ${finalName}`, 'success');
  } catch (err) {
    hideUploadProgress();
    showNotification(`Download failed: ${err.message}`, 'error');
  }
}

function downloadZip(ids, name) {
  return downloadAuthed(`${API}/api/files/download-zip`, {
    method: 'POST',
    body: { ids },
    name,
    label: `${name} (${ids.length} item(s))`,
  });
}

function bulkMove() {
  const ids = getSelectedFileIds();
  if (ids.length === 0) return;
  
  // Show move modal, but move ALL selected when confirmed
  moveOrCopyBulk(ids);
}

async function moveOrCopyBulk(fileIds) {
  try {
    const data = await api("/api/files?folders_only=true");
    const folders = data.files || [];

    const seen = new Set();
    const uniqueFolders = folders.filter((f) => {
      if (seen.has(f.id) || fileIds.includes(f.id)) return false;
      seen.add(f.id);
      return true;
    }).sort((a, b) => (a.path || a.name).localeCompare(b.path || b.name));

    const html = `
      <div class="modal-overlay" id="move-modal" onclick="if(event.target===this)this.remove()">
        <div class="modal-box">
          <h2><i class="bi bi-folder-symlink"></i> Move ${fileIds.length} item(s)</h2>
          <label for="move-search">Search folders:</label>
          <input type="text" id="move-search" placeholder="Type to filter..." oninput="filterMoveList()" style="width:100%;padding:0.5rem;margin:0.5rem 0;background:#0f0f0f;color:#e0e0e0;border:1px solid #333;border-radius:6px">
          <div id="move-folder-list" style="max-height:300px;overflow-y:auto;border:1px solid #333;border-radius:6px;margin:0.5rem 0">
            <div class="move-folder-item" data-id="" onclick="selectMoveFolder(this)" style="padding:0.5rem 0.75rem;cursor:pointer;border-bottom:1px solid #222">
              <i class="bi bi-house"></i> Root (top level)
            </div>
            ${uniqueFolders.map(f => `
              <div class="move-folder-item" data-id="${f.id}" data-path="${esc((f.path || f.name).toLowerCase())}" onclick="selectMoveFolder(this)" style="padding:0.5rem 0.75rem;cursor:pointer;border-bottom:1px solid #222">
                <i class="bi bi-folder-fill" style="color:#f0c040"></i> ${esc(f.path || f.name)}
              </div>
            `).join('')}
          </div>
          <input type="hidden" id="move-destination" value="">
          <div style="display:flex;gap:0.5rem;margin-top:1rem">
            <button onclick="executeBulkMove()">Move</button>
            <button onclick="document.getElementById('move-modal').remove()" style="background:#333">Cancel</button>
          </div>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
    // Store ids for the execute function
    window._bulkMoveIds = fileIds;
  } catch (err) {
    showNotification('Failed: ' + err.message, 'error');
  }
}

async function executeBulkMove() {
  const dest = document.getElementById('move-destination').value || null;
  const ids = window._bulkMoveIds || [];
  try {
    for (const id of ids) {
      await api(`/api/files/${id}`, { method: 'PATCH', body: { parent_id: dest } });
    }
    document.getElementById('move-modal').remove();
    loadFiles();
    showNotification(`${ids.length} item(s) moved`, 'success');
  } catch (err) {
    showNotification('Move failed: ' + err.message, 'error');
  }
}

function bulkShare() {
  const ids = getSelectedFileIds();
  if (ids.length === 0) return;
  // Share all selected with the same user/group
  window._bulkShareIds = ids;
  showShareModal(ids[0], `${ids.length} item(s)`);
}

async function toggleTrash() {
  try {
    const data = await api("/api/files/trash");
    const files = data.files || [];

    const html = `
      <div class="modal-overlay" id="trash-modal" onclick="if(event.target===this)this.remove()">
        <div class="modal-box" style="min-width:500px;max-height:80vh;overflow-y:auto">
          <h2><i class="bi bi-trash3"></i> Trash</h2>
          ${
            files.length === 0
              ? '<p style="color:#888">Trash is empty</p>'
              : `
            <div style="margin-bottom:1rem">
              <button onclick="emptyTrash()" style="background:#c0392b">Empty Trash</button>
            </div>
            <table style="width:100%;border-collapse:collapse">
              ${files
                .map(
                  (f) => `
                <tr style="border-bottom:1px solid #2a2a2a">
                  <td style="padding:0.5rem">${esc(f.name)}</td>
                  <td style="padding:0.5rem;color:#888">${timeAgo(f.deleted_at)}</td>
                  <td style="padding:0.5rem">
                    <button onclick="restoreFromTrash('${f.id}')" style="font-size:0.8rem;padding:0.3rem 0.6rem">Restore</button>
                    <button onclick="permanentDelete('${f.id}')" style="font-size:0.8rem;padding:0.3rem 0.6rem;background:#c0392b">Delete</button>
                  </td>
                </tr>
              `,
                )
                .join("")}
            </table>
          `
          }
          <div style="margin-top:1rem;text-align:right">
            <button onclick="document.getElementById('trash-modal').remove()">Close</button>
          </div>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML("beforeend", html);
  } catch (err) {
    showNotification("Failed to load trash: " + err.message, "error");
  }
}

async function restoreFromTrash(fileId) {
  try {
    await api(`/api/files/trash/${fileId}/restore`, { method: "POST" });
    document.getElementById("trash-modal").remove();
    loadFiles();
    showNotification("File restored", "success");
  } catch (err) {
    showNotification("Restore failed: " + err.message, "error");
  }
}

async function permanentDelete(fileId) {
  if (!confirm("Permanently delete? Cannot be undone.")) return;
  try {
    await api(`/api/files/trash/${fileId}`, { method: "DELETE" });
    document.getElementById("trash-modal").remove();
    toggleTrash(); // Refresh trash list
  } catch (err) {
    showNotification("Delete failed: " + err.message, "error");
  }
}

async function emptyTrash() {
  if (!confirm("Empty all trash? Cannot be undone.")) return;
  try {
    await api("/api/files/trash/empty", { method: "POST" });
    document.getElementById("trash-modal").remove();
    showNotification("Trash emptied", "success");
  } catch (err) {
    showNotification("Failed: " + err.message, "error");
  }
}

// Keep the old renderFiles as alias for compatibility
function renderFiles(files) {
  allFiles = files;
  filterFiles();
}

function getFileIcon(mimeType) {
  if (!mimeType) return "📄";
  if (mimeType.startsWith("image/")) return "🖼️";
  if (mimeType.startsWith("audio/")) return "🎵";
  if (mimeType.startsWith("video/")) return "🎬";
  if (mimeType.includes("spreadsheet") || mimeType.includes("excel"))
    return "📊";
  if (mimeType.includes("presentation") || mimeType.includes("powerpoint"))
    return "📽️";
  if (mimeType.includes("document") || mimeType.includes("word")) return "📝";
  if (mimeType.includes("pdf")) return "📕";
  if (mimeType.includes("text")) return "📄";
  return "📄";
}

function formatSize(bytes) {
  bytes = Number(bytes);
  if (!bytes || bytes === 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let size = bytes;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i++;
  }
  return `${size.toFixed(i > 0 ? 1 : 0)} ${units[i]}`;
}

// Check if a file can be edited (shows edit button)
function isEditable(mimeType, filename) {
  const ext = filename.split(".").pop()?.toLowerCase();
  return isOfficeFile(ext) || isTextFile(ext);
}

// Check if a file can be opened in any viewer
function isOpenable(mimeType, filename) {
  const ext = filename.split(".").pop()?.toLowerCase();
  return (
    isOfficeFile(ext) ||
    isTextFile(ext) ||
    isPdf(ext, mimeType) ||
    isImageFile(ext, mimeType) ||
    isAudioFile(ext, mimeType) ||
    isVideoFile(ext, mimeType)
  );
}

function isOfficeFile(ext) {
  const officeExtensions = [
    "docx",
    "doc",
    "odt",
    "rtf",
    "xlsx",
    "xls",
    "ods",
    "csv",
    "pptx",
    "ppt",
    "odp",
  ];
  return officeExtensions.includes(ext);
}

function isTextFile(ext) {
  const textExtensions = [
    "txt",
    "md",
    "markdown",
    "json",
    "xml",
    "yaml",
    "yml",
    "html",
    "htm",
    "css",
    "js",
    "ts",
    "py",
    "sh",
    "bash",
    "conf",
    "cfg",
    "ini",
    "toml",
    "env",
    "log",
    "c",
    "h",
    "cpp",
    "java",
    "rs",
    "go",
    "zig",
  ];
  return textExtensions.includes(ext);
}

function openFolder(id, name) {
  breadcrumb.push({ id, name });
  currentParentId = id;
  loadFiles();
}

async function openFile(id, name, mimeType) {
  const ext = name.split(".").pop()?.toLowerCase();

  if (isTextFile(ext)) {
    await openTextEditor(id, name);
  } else if (isOfficeFile(ext)) {
    await openOnlyOffice(id, name);
  } else if (isPdf(ext, mimeType)) {
    openPdfViewer(id, name);
  } else if (isImageFile(ext, mimeType)) {
    openImageViewer(id, name);
  } else if (isAudioFile(ext, mimeType)) {
    openAudioPlayer(id, name);
  } else if (isVideoFile(ext, mimeType)) {
    openVideoPlayer(id, name);
  } else {
    downloadFile(id);
  }
}

function isPdf(ext, mimeType) {
  return ext === "pdf" || (mimeType && mimeType.includes("pdf"));
}

function getViewUrl(id) {
  return `${API}/api/files/${id}/view?token=${token}`;
}

function openPdfViewer(id, name) {
  currentViewingFileId = id;
  document.getElementById("editor-screen").style.display = "";
  document.getElementById("editor-filename").textContent = name;
  document.getElementById("editor-download-btn").style.display = "";

  const editorEl = document.getElementById("onlyoffice-editor");
  editorEl.innerHTML = `
    <iframe src="${getViewUrl(id)}#toolbar=1" title="PDF preview: ${escapeAttr(name)}" style="width:100%;height:calc(100vh - 50px);border:none;background:#333;"></iframe>
  `;
}

function isImageFile(ext, mimeType) {
  const imageExts = ["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "ico"];
  return imageExts.includes(ext) || (mimeType && mimeType.startsWith("image/"));
}

function isAudioFile(ext, mimeType) {
  const audioExts = ["mp3", "ogg", "wav", "flac", "aac", "m4a", "wma", "opus"];
  return audioExts.includes(ext) || (mimeType && mimeType.startsWith("audio/"));
}

function isVideoFile(ext, mimeType) {
  const videoExts = ["mp4", "webm", "mov", "avi", "mkv", "ogv", "m4v"];
  return videoExts.includes(ext) || (mimeType && mimeType.startsWith("video/"));
}

function openImageViewer(id, name) {
  currentViewingFileId = id;
  document.getElementById("editor-screen").style.display = "";
  document.getElementById("editor-filename").textContent = name;
  document.getElementById("editor-download-btn").style.display = "";

  const editorEl = document.getElementById("onlyoffice-editor");
  editorEl.innerHTML = `
    <div class="media-viewer">
      <img src="${getViewUrl(id)}" alt="${esc(name)}" style="max-width:100%;max-height:100%;object-fit:contain;">
    </div>
  `;
}

function openAudioPlayer(id, name) {
  currentViewingFileId = id;
  document.getElementById("editor-screen").style.display = "";
  document.getElementById("editor-filename").textContent = name;
  document.getElementById("editor-download-btn").style.display = "";

  const editorEl = document.getElementById("onlyoffice-editor");
  editorEl.innerHTML = `
    <div class="media-viewer">
      <div class="audio-player-container">
        <div class="audio-icon">🎵</div>
        <h3>${esc(name)}</h3>
        <audio controls autoplay src="${getViewUrl(id)}" style="width:100%;max-width:500px;margin-top:1rem;">
          Your browser does not support the audio element.
        </audio>
      </div>
    </div>
  `;
}

function openVideoPlayer(id, name) {
  currentViewingFileId = id;
  document.getElementById("editor-screen").style.display = "";
  document.getElementById("editor-filename").textContent = name;
  document.getElementById("editor-download-btn").style.display = "";

  const editorEl = document.getElementById("onlyoffice-editor");
  editorEl.innerHTML = `
    <div class="media-viewer">
      <video controls autoplay src="${getViewUrl(id)}" style="max-width:100%;max-height:100%;">
        Your browser does not support the video element.
      </video>
    </div>
  `;
}

function downloadCurrentFile() {
  if (currentViewingFileId) {
    downloadFile(currentViewingFileId);
  }
}

async function openTextEditor(id, name) {
  try {
    const response = await fetch(`${API}/api/files/${id}/download`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const content = await response.text();

    document.getElementById("editor-screen").style.display = "";
    document.getElementById("editor-filename").textContent = name;

    const editorEl = document.getElementById("onlyoffice-editor");
    editorEl.innerHTML = `
      <div class="text-editor-container">
        <div class="text-editor-toolbar">
          <button onclick="saveTextFile('${id}')" class="save-btn">💾 Save</button>
          <span class="text-editor-status" id="text-editor-status">Ready</span>
        </div>
        <textarea id="text-editor-content" spellcheck="false">${escapeHtml(content)}</textarea>
      </div>
    `;

    document
      .getElementById("text-editor-content")
      .addEventListener("keydown", function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key === "s") {
          e.preventDefault();
          saveTextFile(id);
        }
      });
  } catch (err) {
    showNotification("Failed to open file: " + err.message, "error");
  }
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

async function saveTextFile(fileId) {
  const content = document.getElementById("text-editor-content").value;
  const statusEl = document.getElementById("text-editor-status");
  statusEl.textContent = "Saving...";

  try {
    const filename = document.getElementById("editor-filename").textContent;
    const blob = new Blob([content], { type: "text/plain" });
    const formData = new FormData();
    formData.append("file", blob, filename);
    if (currentParentId) {
      formData.append("parent_id", currentParentId);
    }

    await api("/api/files/upload", {
      method: "POST",
      body: formData,
    });

    statusEl.textContent = "Saved ✓";
    setTimeout(() => {
      statusEl.textContent = "Ready";
    }, 2000);
  } catch (err) {
    statusEl.textContent = "Save failed!";
    showNotification("Failed to save: " + err.message, "error");
  }
}

async function openOnlyOffice(id, name) {
  try {
    const data = await api(`/wopi/session/${id}`, { method: "POST" });

    // Show editor screen
    document.getElementById("editor-screen").style.display = "";
    document.getElementById("editor-filename").textContent = name;
    document.getElementById("editor-download-btn").style.display = "none";

    // Load Collabora in an iframe with the access token in a form POST
    const editorEl = document.getElementById("onlyoffice-editor");
    const formId = "collabora-form-" + Date.now();
    editorEl.innerHTML = `
      <iframe name="collabora-frame" title="Document editor: ${escapeAttr(name)}" style="width:100%;height:calc(100vh - 50px);border:none;"></iframe>
      <form id="${formId}" action="${data.editor_url}" method="POST" target="collabora-frame" style="display:none">
        <input name="access_token" value="${data.token}">
        <input name="access_token_ttl" value="${data.token_ttl}">
      </form>
    `;
    document.getElementById(formId).submit();
  } catch (err) {
    showNotification("Failed to open editor: " + err.message, "error");
  }
}

function loadOnlyOfficeScript() {
  // No longer needed — Collabora uses iframe
  return Promise.resolve();
}

function closeEditor() {
  if (editorInstance) {
    try {
      editorInstance.destroyEditor();
    } catch (e) {}
    editorInstance = null;
  }
  document.getElementById("onlyoffice-editor").innerHTML = "";
  document.getElementById("editor-screen").style.display = "none";
  if (currentPage === "files") loadFiles();
  if (currentPage === "dashboard") loadDashboard();
}

async function createFolder() {
  const name = prompt("Folder name:");
  if (!name) return;

  try {
    await api("/api/files/mkdir", {
      method: "POST",
      body: { name, parent_id: currentParentId },
    });
    loadFiles();
  } catch (err) {
    showNotification("Failed to create folder: " + err.message, "error");
  }
}

async function uploadFile(e) {
  const files = e.target.files;
  if (!files.length) return;

  clearFolderCache();
  for (const file of files) {
    const relativePath = file.webkitRelativePath || file.name;
    if (relativePath.includes("/")) {
      await uploadFileWithPath(file, relativePath, currentParentId);
    } else {
      await uploadSingleFile(file, currentParentId);
    }
  }

  e.target.value = "";
  loadFiles();
}

function downloadFile(id, event) {
  if (event) event.stopPropagation();
  window.open(
    `${API}/api/files/${id}/view?token=${token}&download=1`,
    "_blank",
  );
}

async function deleteItem(id, event) {
  if (event) event.stopPropagation();
  if (!confirm("Delete this item?")) return;

  try {
    await api(`/api/files/${id}`, { method: "DELETE" });
    loadFiles();
  } catch (err) {
    showNotification("Failed to delete: " + err.message, "error");
  }
}

// ============================================================
// Drag and Drop Upload
// ============================================================

let dragCounter = 0;
let dragDropInitialized = false;

function initDragDrop() {
  if (dragDropInitialized) return;
  dragDropInitialized = true;

  const filesPage = document.getElementById("page-files");
  const overlay = document.getElementById("drop-overlay");

  filesPage.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragCounter++;
    overlay.style.display = "";
  });

  filesPage.addEventListener("dragleave", (e) => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter === 0) {
      overlay.style.display = "none";
    }
  });

  filesPage.addEventListener("dragover", (e) => {
    e.preventDefault();
  });

  filesPage.addEventListener("drop", async (e) => {
    e.preventDefault();
    dragCounter = 0;
    overlay.style.display = "none";

    const items = e.dataTransfer.items;
    let handled = false;

    if (items && items.length > 0) {
      // Try webkitGetAsEntry for folder support
      const entries = [];
      for (let i = 0; i < items.length; i++) {
        const entry = items[i].webkitGetAsEntry?.();
        if (entry) {
          entries.push(entry);
        }
      }

      if (entries.length > 0 && entries.some((e) => e.isDirectory)) {
        clearFolderCache();
        await processEntries(entries, currentParentId);
        loadFiles();
        return;
      }
    }

    // Fallback: plain file drop
    const files = e.dataTransfer.files;
    if (!files.length) return;

    clearFolderCache();
    for (const file of files) {
      // Check if file has a relative path (from folder drop)
      const relativePath = file.webkitRelativePath || file.name;
      if (relativePath.includes("/")) {
        await uploadFileWithPath(file, relativePath, currentParentId);
      } else {
        await uploadSingleFile(file, currentParentId);
      }
    }

    loadFiles();
  });
}

// Recursively process dropped entries (files and folders)
async function processEntries(entries, parentId) {
  for (const entry of entries) {
    if (entry.isFile) {
      const file = await getFileFromEntry(entry);
      await uploadSingleFile(file, parentId);
    } else if (entry.isDirectory) {
      // Create the folder first
      const folderId = await createFolderForUpload(entry.name, parentId);
      if (folderId) {
        // Read folder contents and recurse
        const children = await readDirectoryEntries(entry);
        await processEntries(children, folderId);
      }
    }
  }
}

function getFileFromEntry(entry) {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

function readDirectoryEntries(dirEntry) {
  return new Promise((resolve, reject) => {
    const reader = dirEntry.createReader();
    const allEntries = [];

    function readBatch() {
      reader.readEntries((entries) => {
        if (entries.length === 0) {
          resolve(allEntries);
        } else {
          allEntries.push(...entries);
          readBatch(); // Keep reading until empty (batched API)
        }
      }, reject);
    }

    readBatch();
  });
}

async function createFolderForUpload(name, parentId) {
  try {
    const data = await api("/api/files/mkdir", {
      method: "POST",
      body: { name, parent_id: parentId },
    });
    return data.file.id;
  } catch (err) {
    console.error(`Failed to create folder "${name}":`, err);
    return null;
  }
}

const CHUNK_SIZE = 10 * 1024 * 1024; // 10MB chunks

async function uploadSingleFile(file, parentId) {
  const totalChunks = Math.ceil(file.size / CHUNK_SIZE);

  try {
    showUploadProgress(file.name, 0);

    for (let i = 0; i < totalChunks; i++) {
      const start = i * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, file.size);
      const chunk = file.slice(start, end);

      const res = await fetch(`${API}/api/upload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "x-file-name": file.name,
          "x-chunk-index": String(i),
          "x-total-chunks": String(totalChunks),
          "x-parent-id": parentId || "",
          "x-mime-type": file.type || "application/octet-stream",
          "x-total-size": String(file.size),
        },
        body: chunk,
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || `Chunk ${i} failed (${res.status})`);
      }

      const pct = Math.round(((i + 1) / totalChunks) * 100);
      showUploadProgress(file.name, pct);
    }

    hideUploadProgress();
    if (file.size > CHUNK_SIZE) {
      showNotification(`Uploaded: ${file.name}`, "success");
    }
  } catch (err) {
    hideUploadProgress();
    console.error(`Failed to upload ${file.name}:`, err);
    showNotification(`Upload failed: ${file.name} — ${err.message}`, "error");
  }
}

function showNotification(message, type = "info") {
  const notif = document.createElement("div");
  notif.className = `notification notification-${type}`;
  notif.innerHTML = `<span>${esc(message)}</span><button onclick="this.parentElement.remove()" aria-label="Dismiss">✕</button>`;

  let container = document.getElementById("notification-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "notification-container";
    container.className = "notification-container";
    document.body.appendChild(container);
  }
  container.appendChild(notif);

  // Auto-dismiss after 8 seconds
  setTimeout(() => {
    if (notif.parentElement) notif.remove();
  }, 8000);
}

function showUploadProgress(filename, percent) {
  let bar = document.getElementById("upload-progress-bar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "upload-progress-bar";
    bar.className = "upload-progress";
    bar.innerHTML = `
      <div class="upload-progress-info">
        <span class="upload-progress-name" role="status" aria-live="polite"></span>
        <span class="upload-progress-pct" aria-hidden="true"></span>
      </div>
      <div class="upload-progress-track"><div class="upload-progress-fill"></div></div>
    `;
    document.body.appendChild(bar);
  }
  bar.style.display = "";
  bar.querySelector(".upload-progress-name").textContent = filename;
  // percent === null: busy with no measurable progress (e.g. server building a zip)
  bar.querySelector(".upload-progress-pct").textContent = percent === null ? "Working…" : `${percent}%`;
  const fill = bar.querySelector(".upload-progress-fill");
  fill.style.width = percent === null ? "100%" : `${percent}%`;
  fill.classList.toggle("upload-progress-busy", percent === null);
}

function hideUploadProgress() {
  const bar = document.getElementById("upload-progress-bar");
  if (bar) bar.style.display = "none";
}

// Cache for folder IDs created during batch upload
let folderCache = {};

async function uploadFileWithPath(file, relativePath, rootParentId) {
  const parts = relativePath.split("/");
  const fileName = parts.pop(); // Last part is the actual filename

  // Create each folder in the path
  let parentId = rootParentId;
  let pathSoFar = "";

  for (const folderName of parts) {
    pathSoFar += (pathSoFar ? "/" : "") + folderName;
    const cacheKey = `${parentId || "root"}/${folderName}`;

    if (folderCache[cacheKey]) {
      parentId = folderCache[cacheKey];
    } else {
      const folderId = await createFolderForUpload(folderName, parentId);
      if (folderId) {
        folderCache[cacheKey] = folderId;
        parentId = folderId;
      } else {
        // Folder might already exist — try to find it
        try {
          const params = parentId ? `?parent_id=${parentId}` : "";
          const data = await api(`/api/files${params}`);
          const existing = data.files.find(
            (f) => f.name === folderName && f.is_directory,
          );
          if (existing) {
            folderCache[cacheKey] = existing.id;
            parentId = existing.id;
          } else {
            console.error(`Could not create or find folder: ${folderName}`);
            return;
          }
        } catch (err) {
          console.error(`Error finding folder ${folderName}:`, err);
          return;
        }
      }
    }
  }

  // Upload the file into the final folder
  const renamedFile = new File([file], fileName, { type: file.type });
  await uploadSingleFile(renamedFile, parentId);
}

// Clear folder cache before a new batch
function clearFolderCache() {
  folderCache = {};
}

// ============================================================
// Admin
// ============================================================

async function loadAdminData() {
  // Double-check admin status
  if (!currentUser?.is_admin) {
    navigateTo("dashboard");
    return;
  }
  const [settingsData, usersData, groupsData] = await Promise.all([
    api("/api/admin/settings"),
    api("/api/admin/users"),
    api("/api/groups"),
  ]);

  document.getElementById("allow-reg-toggle").checked =
    settingsData.settings.allow_registration === "true";

  renderUsersList(usersData.users);
  renderGroupsList(groupsData.groups);
}

function renderUsersList(users) {
  const el = document.getElementById("users-list");
  el.innerHTML = users
    .map(
      (u) => `
    <div class="user-row">
      <div class="user-info-admin">
        <strong>${esc(u.username)}</strong>
        <span class="user-email">${esc(u.email)}</span>
      </div>
      <div class="badges">
        ${u.is_admin ? '<span class="badge admin">Admin</span>' : ""}
        ${!u.is_active ? '<span class="badge inactive">Inactive</span>' : ""}
      </div>
      <div>
        ${
          u.id !== currentUser.id
            ? `
          <button onclick="toggleUserActive('${u.id}', ${!u.is_active})">${u.is_active ? "Deactivate" : "Activate"}</button>
          <button onclick="toggleUserAdmin('${u.id}', ${!u.is_admin})">${u.is_admin ? "Remove Admin" : "Make Admin"}</button>
          <button onclick="resetUserPassword('${u.id}', ${jsArg(u.username)})">Reset Password</button>
          <button onclick="deleteUser('${u.id}')">Delete</button>
        `
            : "(you)"
        }
      </div>
    </div>
  `,
    )
    .join("");
}

async function toggleRegistration() {
  const checked = document.getElementById("allow-reg-toggle").checked;
  await api("/api/admin/settings/allow_registration", {
    method: "PUT",
    body: { value: checked ? "true" : "false" },
  });
}

async function toggleUserActive(userId, active) {
  await api(`/api/admin/users/${userId}`, {
    method: "PATCH",
    body: { is_active: active },
  });
  loadAdminData();
}

async function toggleUserAdmin(userId, admin) {
  await api(`/api/admin/users/${userId}`, {
    method: "PATCH",
    body: { is_admin: admin },
  });
  loadAdminData();
}

async function deleteUser(userId) {
  if (!confirm("Delete this user? This cannot be undone.")) return;
  await api(`/api/admin/users/${userId}`, { method: "DELETE" });
  loadAdminData();
}

async function resetUserPassword(userId, username) {
  const newPassword = prompt(`New password for ${username} (min 8 chars):`);
  if (!newPassword || newPassword.length < 8) {
    if (newPassword)
      showNotification("Password must be at least 8 characters", "error");
    return;
  }
  try {
    await api(`/api/admin/users/${userId}/password`, {
      method: "PUT",
      body: { password: newPassword },
    });
    showNotification(`Password reset for ${username}`, "success");
  } catch (err) {
    showNotification("Failed: " + err.message, "error");
  }
}

function showCreateUser() {
  document.getElementById("create-user-form").style.display = "";
}

function hideCreateUser() {
  document.getElementById("create-user-form").style.display = "none";
}

async function createUser() {
  try {
    await api("/api/admin/users", {
      method: "POST",
      body: {
        username: document.getElementById("new-user-username").value,
        email: document.getElementById("new-user-email").value,
        password: document.getElementById("new-user-password").value,
        is_admin: document.getElementById("new-user-admin").checked,
      },
    });
    hideCreateUser();
    loadAdminData();
  } catch (err) {
    showNotification("Failed to create user: " + err.message, "error");
  }
}

// ============================================================
// Groups Management (Admin)
// ============================================================

function renderGroupsList(groups) {
  const el = document.getElementById("groups-list");
  if (!groups || groups.length === 0) {
    el.innerHTML = '<p style="color:#888">No groups yet</p>';
    return;
  }
  el.innerHTML = groups
    .map(
      (g) => `
    <div class="admin-section" style="padding:1rem;margin-bottom:0.75rem">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem">
        <strong>${esc(g.name)}</strong>
        <span style="color:#888;font-size:0.8rem">${g.member_count} members</span>
      </div>
      ${g.description ? `<p style="color:#888;font-size:0.85rem;margin-bottom:0.5rem">${esc(g.description)}</p>` : ""}
      <div style="display:flex;gap:0.5rem;margin-bottom:0.5rem">
        <label for="add-member-${g.id}" class="sr-only">Add username to ${escapeAttr(g.name)}</label>
        <input type="text" id="add-member-${g.id}" placeholder="Add username" style="flex:1;padding:0.3rem 0.5rem;font-size:0.85rem">
        <button onclick="addGroupMember('${g.id}')" style="padding:0.3rem 0.6rem;font-size:0.8rem">Add</button>
        <button onclick="viewGroupMembers('${g.id}', ${jsArg(g.name)})" style="padding:0.3rem 0.6rem;font-size:0.8rem;background:#333">Members</button>
        <button onclick="viewGroupShares('${g.id}', ${jsArg(g.name)})" style="padding:0.3rem 0.6rem;font-size:0.8rem;background:#2d6b3f">Shares</button>
        <button onclick="deleteGroup('${g.id}')" style="padding:0.3rem 0.6rem;font-size:0.8rem;background:#c0392b">Delete</button>
      </div>
    </div>
  `,
    )
    .join("");
}

async function createGroup() {
  const name = document.getElementById("new-group-name").value.trim();
  if (!name) return;
  try {
    await api("/api/groups", { method: "POST", body: { name } });
    document.getElementById("new-group-name").value = "";
    showNotification(`Group "${name}" created`, "success");
    loadAdminData();
  } catch (err) {
    showNotification("Failed: " + err.message, "error");
  }
}

async function addGroupMember(groupId) {
  const input = document.getElementById(`add-member-${groupId}`);
  const username = input.value.trim();
  if (!username) return;
  try {
    await api(`/api/groups/${groupId}/members`, {
      method: "POST",
      body: { username },
    });
    input.value = "";
    showNotification(`Added ${username} to group`, "success");
    loadAdminData();
  } catch (err) {
    showNotification("Failed: " + err.message, "error");
  }
}

async function viewGroupMembers(groupId, groupName) {
  try {
    const data = await api(`/api/groups/${groupId}/members`);
    const members = data.members || [];

    const html = `
      <div class="modal-overlay" id="members-modal" onclick="if(event.target===this)this.remove()">
        <div class="modal-box" style="min-width:400px">
          <h2><i class="bi bi-people"></i> ${esc(groupName)} Members</h2>
          ${
            members.length === 0
              ? '<p style="color:#888">No members yet</p>'
              : `
            <table style="width:100%;border-collapse:collapse">
              ${members
                .map(
                  (m) => `
                <tr style="border-bottom:1px solid #2a2a2a">
                  <td style="padding:0.5rem"><strong>${esc(m.username)}</strong></td>
                  <td style="padding:0.5rem;color:#888">${esc(m.email)}</td>
                  <td style="padding:0.5rem">
                    <button onclick="removeGroupMember('${groupId}', '${m.id}')" style="font-size:0.8rem;padding:0.2rem 0.5rem;background:#c0392b">Remove</button>
                  </td>
                </tr>
              `,
                )
                .join("")}
            </table>
          `
          }
          <div style="margin-top:1rem;text-align:right">
            <button onclick="document.getElementById('members-modal').remove()">Close</button>
          </div>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML("beforeend", html);
  } catch (err) {
    showNotification("Failed: " + err.message, "error");
  }
}

async function removeGroupMember(groupId, userId) {
  try {
    await api(`/api/groups/${groupId}/members/${userId}`, { method: "DELETE" });
    document.getElementById("members-modal").remove();
    showNotification("Member removed", "success");
    loadAdminData();
  } catch (err) {
    showNotification("Failed: " + err.message, "error");
  }
}

async function deleteGroup(groupId) {
  if (!confirm("Delete this group? All group shares will be revoked.")) return;
  try {
    await api(`/api/groups/${groupId}`, { method: "DELETE" });
    showNotification("Group deleted", "success");
    loadAdminData();
  } catch (err) {
    showNotification("Failed: " + err.message, "error");
  }
}

async function viewGroupShares(groupId, groupName) {
  try {
    const data = await api(`/api/groups/${groupId}/shares`);
    const shares = data.shares || [];

    const html = `
      <div class="modal-overlay" id="group-shares-modal" onclick="if(event.target===this)this.remove()">
        <div class="modal-box" style="min-width:450px">
          <h2><i class="bi bi-share"></i> ${esc(groupName)} Shares</h2>
          ${shares.length === 0 ? '<p style="color:#888">No files shared with this group yet</p>' : `
            <table style="width:100%;border-collapse:collapse">
              <tr style="color:#888;font-size:0.8rem;border-bottom:1px solid #2a2a2a">
                <td style="padding:0.5rem">File/Folder</td>
                <td style="padding:0.5rem">Permission</td>
                <td style="padding:0.5rem">Actions</td>
              </tr>
              ${shares.map(s => `
                <tr style="border-bottom:1px solid #2a2a2a">
                  <td style="padding:0.5rem">
                    <i class="bi ${s.is_directory ? 'bi-folder-fill' : 'bi-file-earmark'}" style="color:${s.is_directory ? '#f0c040' : '#888'}"></i>
                    ${esc(s.file_name)}
                  </td>
                  <td style="padding:0.5rem;color:#888">${esc(s.permission)}</td>
                  <td style="padding:0.5rem">
                    <button onclick="removeGroupShare('${s.share_id}')" style="font-size:0.8rem;padding:0.2rem 0.5rem;background:#c0392b">Remove</button>
                  </td>
                </tr>
              `).join('')}
            </table>
          `}
          <div style="margin-top:1rem;text-align:right">
            <button onclick="document.getElementById('group-shares-modal').remove()">Close</button>
          </div>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
  } catch (err) {
    showNotification('Failed to load shares: ' + err.message, 'error');
  }
}

async function removeGroupShare(shareId) {
  try {
    await api(`/api/shares/revoke/${shareId}`, { method: 'DELETE' });
    document.getElementById('group-shares-modal').remove();
    showNotification('Share removed', 'success');
  } catch (err) {
    showNotification('Failed: ' + err.message, 'error');
  }
}

// ============================================================
// File Action Dropdown Menu
// ============================================================

let activeFileMenu = null;

function closeFileMenu() {
  if (activeFileMenu) {
    activeFileMenu.remove();
    activeFileMenu = null;
  }
}

function toggleFileMenu(event, fileId, fileName, mimeType, isDir) {
  event.stopPropagation();
  closeFileMenu();

  const ext = fileName.split(".").pop()?.toLowerCase();
  const items = [
    ...(!isDir ? [{ label: "Open", icon: "bi-box-arrow-up-right", action: () => openFile(fileId, fileName, mimeType) }] : []),
    ...(isDir ? [{ label: "Open Folder", icon: "bi-folder2-open", action: () => openFolder(fileId, fileName) }] : []),
    { label: "Download", icon: "bi-download", action: () => downloadFile(fileId) },
    { label: "Rename", icon: "bi-pencil", action: () => renameFile(fileId, fileName) },
    { label: "Move", icon: "bi-folder-symlink", action: () => moveOrCopy(fileId) },
    { label: "Share", icon: "bi-share", action: () => showShareModal(fileId, fileName) },
    { label: "Details", icon: "bi-info-circle", action: () => showFileDetails(fileId) },
    { divider: true },
    { label: "Delete", icon: "bi-trash3", danger: true, action: () => deleteItem(fileId) },
  ];

  const btn = event.currentTarget;
  const rect = btn.getBoundingClientRect();

  const menu = document.createElement("div");
  menu.className = "popup";
  menu.id = `popup-file-menu-${fileId}`;
  menu.innerHTML = items
    .map((item) => {
      if (item.divider) return '<div class="context-menu-divider"></div>';
      return `<div class="context-menu-item${item.danger ? " danger" : ""}" data-action="${item.label}"><i class="bi ${item.icon}"></i> ${item.label}</div>`;
    })
    .join("");

  menu.querySelectorAll(".context-menu-item[data-action]").forEach((el) => {
    el.addEventListener("click", () => {
      const item = items.find((i) => i.label === el.dataset.action);
      if (item?.action) item.action();
      closeFileMenu();
    });
  });

  document.body.appendChild(menu);

  const menuHeight = menu.offsetHeight;
  const top = rect.top + rect.height / 2 - menuHeight / 2 + 2;
  Object.assign(menu.style, {
    position: "fixed",
    left: `${rect.left}px`,
    top: `${Math.max(4, Math.min(top, window.innerHeight - menuHeight - 4))}px`,
  });
  menu.classList.add("is-active");
  activeFileMenu = menu;
}

// Close file menu when clicking outside it
document.addEventListener('click', (e) => {
  if (activeFileMenu && !e.target.closest('.popup') && !e.target.closest('.action-dropdown-btn')) {
    closeFileMenu();
  }
  if (!e.target.closest('.user-dropdown')) {
    const userMenu = document.getElementById('user-dropdown-menu');
    if (userMenu) userMenu.style.display = 'none';
    document.getElementById('user-menu-btn')?.setAttribute('aria-expanded', 'false');
  }
});

// ============================================================
// Favorites
// ============================================================
async function addToFavorites(fileId) {
  try {
    await api("/api/files/favorite", {
      method: "POST",
      body: { file_id: fileId },
    });
    showNotification("Added to favorites", "success");
  } catch (err) {
    showNotification("Failed: " + err.message, "error");
  }
}

// ============================================================
// File Details Modal
// ============================================================
async function showFileDetails(fileId) {
  try {
    const data = await api(`/api/files/${fileId}`);
    const f = data.file;
    const detailHtml = `
      <div class="modal-overlay" id="details-modal" onclick="if(event.target===this)this.remove()">
        <div class="modal-box" style="min-width:400px">
          <h2><i class="bi bi-info-circle"></i> File Details</h2>
          <table style="width:100%;border-collapse:collapse">
            <tr><td style="padding:0.5rem;color:#888">Name</td><td style="padding:0.5rem">${esc(f.name)}</td></tr>
            <tr><td style="padding:0.5rem;color:#888">Type</td><td style="padding:0.5rem">${esc(f.mime_type || (f.is_directory ? "Folder" : "Unknown"))}</td></tr>
            <tr><td style="padding:0.5rem;color:#888">Size</td><td style="padding:0.5rem">${f.is_directory ? "Folder" : formatSize(f.size)}</td></tr>
            <tr><td style="padding:0.5rem;color:#888">Path</td><td style="padding:0.5rem;word-break:break-all">${esc(f.path)}</td></tr>
            <tr><td style="padding:0.5rem;color:#888">Created</td><td style="padding:0.5rem">${new Date(f.created_at).toLocaleString()}</td></tr>
            <tr><td style="padding:0.5rem;color:#888">Modified</td><td style="padding:0.5rem">${new Date(f.updated_at).toLocaleString()}</td></tr>
          </table>
          <div style="margin-top:1rem;text-align:right">
            <button onclick="document.getElementById('details-modal').remove()">Close</button>
          </div>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML("beforeend", detailHtml);
  } catch (err) {
    showNotification("Failed to load details: " + err.message, "error");
  }
}

// ============================================================
// Manage View (toggle between list/grid - placeholder for now)
// ============================================================
function manageView(fileId) {
  showNotification("View options coming in a future update", "info");
}

// ============================================================
// Move or Copy
// ============================================================
async function moveOrCopy(fileId) {
  // Get folder list for destination picker
  try {
    const data = await api("/api/files?folders_only=true");
    const folders = data.files || [];

    // Deduplicate and sort by path
    const seen = new Set();
    const uniqueFolders = folders.filter((f) => {
      if (seen.has(f.id) || f.id === fileId) return false;
      seen.add(f.id);
      return true;
    }).sort((a, b) => (a.path || a.name).localeCompare(b.path || b.name));

    const html = `
      <div class="modal-overlay" id="move-modal" onclick="if(event.target===this)this.remove()">
        <div class="modal-box">
          <h2><i class="bi bi-folder-symlink"></i> Move File</h2>
          <label for="move-search">Search folders:</label>
          <input type="text" id="move-search" placeholder="Type to filter..." oninput="filterMoveList()" style="width:100%;padding:0.5rem;margin:0.5rem 0;background:#0f0f0f;color:#e0e0e0;border:1px solid #333;border-radius:6px">
          <div id="move-folder-list" style="max-height:300px;overflow-y:auto;border:1px solid #333;border-radius:6px;margin:0.5rem 0">
            <div class="move-folder-item" data-id="" onclick="selectMoveFolder(this)" style="padding:0.5rem 0.75rem;cursor:pointer;border-bottom:1px solid #222">
              <i class="bi bi-house"></i> Root (top level)
            </div>
            ${uniqueFolders.map(f => `
              <div class="move-folder-item" data-id="${f.id}" data-path="${esc((f.path || f.name).toLowerCase())}" onclick="selectMoveFolder(this)" style="padding:0.5rem 0.75rem;cursor:pointer;border-bottom:1px solid #222">
                <i class="bi bi-folder-fill" style="color:#f0c040"></i> ${esc(f.path || f.name)}
              </div>
            `).join('')}
          </div>
          <input type="hidden" id="move-destination" value="">
          <div style="display:flex;gap:0.5rem;margin-top:1rem">
            <button onclick="executeMoveFile('${fileId}')">Move</button>
            <button onclick="document.getElementById('move-modal').remove()" style="background:#333">Cancel</button>
          </div>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML("beforeend", html);
  } catch (err) {
    showNotification("Failed: " + err.message, "error");
  }
}

function filterMoveList() {
  const query = document.getElementById('move-search').value.toLowerCase();
  document.querySelectorAll('#move-folder-list .move-folder-item').forEach(item => {
    const path = item.dataset.path || '';
    const text = item.textContent.toLowerCase();
    item.style.display = (!query || path.includes(query) || text.includes(query)) ? '' : 'none';
  });
}

function selectMoveFolder(el) {
  document.querySelectorAll('#move-folder-list .move-folder-item').forEach(item => {
    item.style.background = '';
  });
  el.style.background = '#1a3a5a';
  document.getElementById('move-destination').value = el.dataset.id || '';
}

async function executeMoveFile(fileId) {
  const dest = document.getElementById("move-destination").value || null;
  try {
    await api(`/api/files/${fileId}`, {
      method: "PATCH",
      body: { parent_id: dest },
    });
    document.getElementById("move-modal").remove();
    loadFiles();
    showNotification("File moved", "success");
  } catch (err) {
    showNotification("Move failed: " + err.message, "error");
  }
}

// ============================================================
// Save As (download in different format)
// ============================================================
function saveAs(fileId, format) {
  // Use the view endpoint with a format conversion query
  // For now, just download the original — format conversion requires Collabora API
  showNotification(
    `Save as ${format.toUpperCase()} — downloading original for now. Full conversion coming soon.`,
    "info",
  );
  downloadFile(fileId);
}

// ============================================================
// Share Modal
// ============================================================
let shareFileId = null;

function showShareModal(fileId, fileName) {
  shareFileId = fileId;
  document.getElementById("share-filename").textContent = fileName;
  document.getElementById("share-username").value = "";
  document.getElementById("share-expiry").value = "";
  document.getElementById("share-result").style.display = "none";
  document.getElementById("share-modal").style.display = "";
}

function closeShareModal() {
  document.getElementById("share-modal").style.display = "none";
  shareFileId = null;
}

async function shareWithUser() {
  const username = document.getElementById("share-username").value.trim();
  const groupName = document.getElementById("share-group").value.trim();

  if (!username && !groupName) {
    showNotification("Enter a username or group name", "error");
    return;
  }

  try {
    const body = {
      file_id: shareFileId,
      permission: document.getElementById("share-permission").value,
      expires_in_days: document.getElementById("share-expiry").value
        ? Number(document.getElementById("share-expiry").value)
        : null,
    };

    if (username) {
      body.shared_with_username = username;
    } else {
      body.shared_with_group = groupName;
    }

    await api("/api/shares/create", { method: "POST", body });
    showNotification(`Shared with ${username || groupName}`, "success");
    closeShareModal();
  } catch (err) {
    showNotification("Share failed: " + err.message, "error");
  }
}

async function generateShareLink() {
  try {
    const data = await api("/api/shares/create", {
      method: "POST",
      body: {
        file_id: shareFileId,
        permission: document.getElementById("share-permission").value,
        expires_in_days: document.getElementById("share-expiry").value
          ? Number(document.getElementById("share-expiry").value)
          : null,
      },
    });

    const link = `${window.location.origin}/api/shares/public/${data.share.share_token}/download`;
    document.getElementById("share-link-output").value = link;
    document.getElementById("share-result").style.display = "";
  } catch (err) {
    showNotification("Failed to generate link: " + err.message, "error");
  }
}

// ============================================================
// Storage Display (Dashboard)
// ============================================================
async function loadStorageInfo() {
  try {
    const data = await api("/api/profile/storage");
    const usedGB = (data.used_bytes / 1073741824).toFixed(2);

    // Dashboard widget
    const el = document.getElementById("storage-display");
    if (el) {
      if (data.unlimited) {
        el.innerHTML = `
          <div style="font-size:0.9rem"><strong>${usedGB} GB</strong> used</div>
          <div style="color:#888;font-size:0.8rem">Unlimited storage (admin)</div>
        `;
      } else {
        const quotaGB = (data.quota_bytes / 1073741824).toFixed(1);
        const pct = data.percent_used;
        const barColor =
          pct > 90 ? "#ff4444" : pct > 70 ? "#ffaa00" : "#4a9eff";
        el.innerHTML = `
          <div style="font-size:0.9rem"><strong>${usedGB} GB</strong> of ${quotaGB} GB used</div>
          <div style="height:6px;background:#333;border-radius:3px;margin-top:0.5rem;overflow:hidden">
            <div style="height:100%;width:${pct}%;background:${barColor};border-radius:3px"></div>
          </div>
          <div style="color:#888;font-size:0.8rem;margin-top:0.3rem">${pct}% used</div>
        `;
      }
    }

    // Files page bar
    const filesBar = document.getElementById("files-storage-bar");
    if (filesBar) {
      if (data.unlimited) {
        filesBar.innerHTML = `<span style="color:#888;font-size:0.8rem"><i class="bi bi-hdd"></i> ${usedGB} GB used (unlimited)</span>`;
      } else {
        const quotaGB = (data.quota_bytes / 1073741824).toFixed(1);
        const pct = data.percent_used;
        const barColor =
          pct > 90 ? "#ff4444" : pct > 70 ? "#ffaa00" : "#4a9eff";
        filesBar.innerHTML = `
          <span style="color:#888;font-size:0.8rem"><i class="bi bi-hdd"></i> ${usedGB} / ${quotaGB} GB</span>
          <div style="width:100px;height:4px;background:#333;border-radius:2px;display:inline-block;margin-left:0.5rem;vertical-align:middle">
            <div style="height:100%;width:${pct}%;background:${barColor};border-radius:2px"></div>
          </div>
        `;
      }
    }
  } catch (err) {}
}

async function renameFile(fileId, currentName) {
  const newName = prompt("New name:", currentName);
  if (!newName || newName === currentName) return;
  try {
    await api(`/api/files/${fileId}`, {
      method: "PATCH",
      body: { name: newName },
    });
    loadFiles();
  } catch (err) {
    showNotification("Rename failed: " + err.message, "error");
  }
}

// ============================================================
// Public Files
// ============================================================
let publicParentId = null;
let publicBreadcrumb = [{ id: null, name: "Public" }];

async function loadPublicFiles() {
  try {
    const params = publicParentId ? `?parent_id=${publicParentId}` : "";
    const data = await api(`/api/public${params}`);
    renderPublicFiles(data.files);
    renderPublicBreadcrumb();
  } catch (err) {
    document.getElementById("public-table-body").innerHTML =
      `<tr><td colspan="5" style="text-align:center;padding:2rem;color:#666">Failed to load: ${err.message}</td></tr>`;
  }
}

function renderPublicBreadcrumb() {
  const el = document.getElementById("public-breadcrumb");
  el.innerHTML = publicBreadcrumb
    .map((item, i) => {
      if (i === publicBreadcrumb.length - 1) return `<span>${esc(item.name)}</span>`;
      return `<a href="#" onclick="navigatePublicBreadcrumb(${i})">${esc(item.name)}</a> /`;
    })
    .join(" ");
}

function navigatePublicBreadcrumb(index) {
  publicBreadcrumb = publicBreadcrumb.slice(0, index + 1);
  publicParentId = publicBreadcrumb[publicBreadcrumb.length - 1].id;
  loadPublicFiles();
}

function renderPublicFiles(files) {
  const tbody = document.getElementById("public-table-body");
  if (files.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:3rem;color:#666"><i class="bi bi-folder2-open" style="font-size:2rem;display:block;margin-bottom:0.5rem"></i>Public folder is empty. Upload something for everyone to see.</td></tr>`;
    return;
  }
  tbody.innerHTML = files
    .map(
      (f) => `
    <tr>
      <td class="col-name">
        <div class="file-name-cell" ondblclick="${f.is_directory ? `openPublicFolder('${f.id}', ${jsArg(f.name)})` : `downloadPublicFile('${f.id}')`}">
          <span class="file-icon">${f.is_directory ? '<i class="bi bi-folder-fill" style="color:#f0c040"></i>' : getFileIconHtml(f)}</span>
          <span class="file-label">${esc(f.name)}</span>
        </div>
      </td>
      <td class="col-type">${f.is_directory ? "Folder" : getFileTypeLabel(f)}</td>
      <td class="col-size">${f.is_directory ? (f.folder_size ? formatSize(f.folder_size) : "—") : formatSize(f.size)}</td>
      <td class="col-modified">${esc(f.uploaded_by)}</td>
      <td class="col-actions">
        <div class="file-actions-cell">
          <button onclick="downloadPublicFile('${f.id}')" title="${f.is_directory ? 'Download folder as zip' : 'Download'}" aria-label="${f.is_directory ? 'Download folder as zip' : 'Download'}: ${escapeAttr(f.name)}"><i class="bi bi-download" aria-hidden="true"></i></button>
          <button onclick="deletePublicItem('${f.id}')" title="Delete"><i class="bi bi-trash3"></i></button>
        </div>
      </td>
    </tr>
  `,
    )
    .join("");
}

function openPublicFolder(id, name) {
  publicBreadcrumb.push({ id, name });
  publicParentId = id;
  loadPublicFiles();
}

// Public downloads need the auth header, so they can't use window.open.
// Folders come back from the server as a zip.
function downloadPublicFile(id) {
  return downloadAuthed(`${API}/api/public/${id}/download`);
}

async function deletePublicItem(id) {
  if (!confirm("Delete this from Public?")) return;
  try {
    await api(`/api/public/${id}`, { method: "DELETE" });
    loadPublicFiles();
  } catch (err) {
    showNotification("Delete failed: " + err.message, "error");
  }
}

async function createPublicFolder() {
  const name = prompt("Folder name:");
  if (!name) return;
  try {
    await api("/api/public/mkdir", {
      method: "POST",
      body: { name, parent_id: publicParentId },
    });
    loadPublicFiles();
  } catch (err) {
    showNotification(err.message, "error");
  }
}

async function uploadPublicFile(e) {
  const files = e.target.files;
  if (!files.length) return;
  for (const file of files) {
    const formData = new FormData();
    formData.append("file", file);
    if (publicParentId) formData.append("parent_id", publicParentId);
    try {
      await api("/api/public/upload", { method: "POST", body: formData });
    } catch (err) {
      console.error(`Failed to upload ${file.name}:`, err);
    }
  }
  e.target.value = "";
  loadPublicFiles();
}

// ============================================================
// Shared With Me + My Shares
// ============================================================
async function loadSharedFiles() {
  try {
    const [sharedWithMe, myShares] = await Promise.all([
      api("/api/shares/shared-with-me"),
      api("/api/shares/my"),
    ]);
    renderSharedFiles(sharedWithMe.shares, myShares.shares);
  } catch (err) {
    document.getElementById("shared-table-body").innerHTML =
      `<tr><td colspan="5" style="text-align:center;padding:2rem;color:#666">Failed to load: ${err.message}</td></tr>`;
  }
}

function renderSharedFiles(sharedWithMe, myShares) {
  const tbody = document.getElementById("shared-table-body");

  let html = "";

  // My shares section
  if (myShares && myShares.length > 0) {
    html += `<tr><td colspan="5" style="padding:1rem;font-weight:bold;color:#4a9eff;border-bottom:1px solid #2a2a2a">Files you shared</td></tr>`;
    html += `<tr style="color:#888;font-size:0.8rem;border-bottom:1px solid #2a2a2a">
      <td style="padding:0.5rem">Name</td>
      <td style="padding:0.5rem">Permission</td>
      <td style="padding:0.5rem">Shared To</td>
      <td style="padding:0.5rem">Type</td>
      <td style="padding:0.5rem">Actions</td>
    </tr>`;
    html += myShares
      .map(
        (s) => `
      <tr>
        <td class="col-name"><span class="file-label">${esc(s.file_name)}</span></td>
        <td class="col-type">${esc(s.permission)}</td>
        <td class="col-size">${esc(s.shared_with || s.shared_with_group || "Public link")}</td>
        <td class="col-modified">${s.share_token ? '<i class="bi bi-link-45deg"></i> Link' : s.shared_with ? '<i class="bi bi-person"></i> User' : '<i class="bi bi-people"></i> Group'}</td>
        <td class="col-actions">
          <div class="file-actions-cell">
            <button onclick="revokeShare('${s.id}')" title="Revoke"><i class="bi bi-x-circle" style="color:#ff5555"></i></button>
          </div>
        </td>
      </tr>
    `,
      )
      .join("");
  }

  // Shared with me section
  if (sharedWithMe && sharedWithMe.length > 0) {
    html += `<tr><td colspan="5" style="padding:1rem;font-weight:bold;color:#27ae60;border-bottom:1px solid #2a2a2a">Shared with you</td></tr>`;
    html += sharedWithMe
      .map(
        (s) => `
      <tr>
        <td class="col-name">
          <div class="file-name-cell">
            <span class="file-icon"><i class="bi bi-file-earmark-arrow-down" style="color:#9b59b6"></i></span>
            <span class="file-label">${esc(s.file_name)}</span>
          </div>
        </td>
        <td class="col-type">${esc(s.permission)}</td>
        <td class="col-size">${formatSize(s.size)}</td>
        <td class="col-modified">${esc(s.owner)}</td>
        <td class="col-actions">
          <div class="file-actions-cell">
            <button onclick="downloadSharedFile('${s.file_id}')" title="Download"><i class="bi bi-download"></i></button>
          </div>
        </td>
      </tr>
    `,
      )
      .join("");
  }

  if (!html) {
    html = `<tr><td colspan="5" style="text-align:center;padding:3rem;color:#666">No shares yet.</td></tr>`;
  }

  tbody.innerHTML = html;
}

async function revokeShare(shareId) {
  if (!confirm("Revoke this share?")) return;
  try {
    await api(`/api/shares/revoke/${shareId}`, { method: "DELETE" });
    showNotification("Share revoked", "success");
    loadSharedFiles();
  } catch (err) {
    showNotification("Failed: " + err.message, "error");
  }
}

function downloadSharedFile(fileId) {
  window.open(
    `${API}/api/files/${fileId}/view?token=${token}&download=1`,
    "_blank",
  );
}

// ============================================================
// Init
// ============================================================

if (token) {
  showApp();
} else {
  setView("auth");
}

// ============================================================
// User Dropdown
// ============================================================
function toggleUserDropdown() {
  const menu = document.getElementById("user-dropdown-menu");
  // Use explicit flex/none — Bootstrap's .dropdown-menu sets display:none,
  // so an empty string would fall back to hidden instead of showing. Use
  // "flex" (not "block") so the menu's d-flex flex-column layout applies.
  const isHidden = window.getComputedStyle(menu).display === "none";
  menu.style.display = isHidden ? "flex" : "none";
  // Keep the toggle's expanded state in sync for screen readers.
  document.getElementById("user-menu-btn").setAttribute("aria-expanded", String(isHidden));
}



// ============================================================
// User Settings
// ============================================================
function showUserSettings() {
  document.getElementById("user-dropdown-menu").style.display = "none";
  document.getElementById("user-menu-btn").setAttribute("aria-expanded", "false");
  loadUserProfile();
  document.getElementById("settings-modal").style.display = "";
}

function closeSettings() {
  document.getElementById("settings-modal").style.display = "none";
}

async function loadUserProfile() {
  try {
    const data = await api("/api/profile");
    document.getElementById("settings-zip").value =
      data.profile?.zip_code || "";
    document.getElementById("settings-calendar").value =
      data.profile?.google_calendar || "";
  } catch (err) {}
}

async function saveUserSettings() {
  try {
    await api("/api/profile", {
      method: "PUT",
      body: {
        zip_code: document.getElementById("settings-zip").value,
        google_calendar: document.getElementById("settings-calendar").value,
      },
    });
    closeSettings();
    loadWeather();
    loadCalendar();
  } catch (err) {
    showNotification("Failed to save: " + err.message, "error");
  }
}

// ============================================================
// Calendar
// ============================================================
async function loadCalendar() {
  try {
    const data = await api("/api/profile");
    const cal = data.profile?.google_calendar;
    const section = document.getElementById("calendar-widget-section");
    const widget = document.getElementById("calendar-widget");

    if (!cal) {
      section.style.display = "none";
      return;
    }

    section.style.display = "";

    // If it's already a full embed URL, use it; otherwise construct from calendar ID
    let embedUrl;
    if (cal.startsWith("http")) {
      embedUrl = cal;
    } else {
      embedUrl = `https://calendar.google.com/calendar/embed?src=${encodeURIComponent(cal)}&ctz=America/New_York&mode=AGENDA&showTitle=0&showNav=1&showPrint=0&showTabs=0&showCalendars=0`;
    }

    widget.innerHTML = `<iframe src="${esc(embedUrl)}" title="Your Google Calendar agenda" style="width:100%;height:300px;border:none;border-radius:8px" frameborder="0"></iframe>`;
  } catch (err) {}
}

// ============================================================
// Announcements
// ============================================================
async function loadAnnouncements() {
  try {
    const data = await api('/api/announcements');
    const list = document.getElementById('announcements-list');

    // Show "New" button for admins/announcers
    const canPost = currentUser?.is_admin; // We'll also check group membership
    document.getElementById('new-announcement-btn').style.display = canPost ? '' : 'none';

    if (!data.announcements || data.announcements.length === 0) {
      list.innerHTML = '<p class="widget-placeholder">No announcements</p>';
      return;
    }

    list.innerHTML = data.announcements.map(a => `
      <div style="padding:0.75rem;margin-bottom:0.5rem;background:${a.is_read ? 'transparent' : 'rgba(74,158,255,0.05)'};border:1px solid ${a.is_read ? '#2a2a2a' : '#4a9eff33'};border-radius:8px">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong>${esc(a.title)}</strong>
          ${!a.is_read ? `<button onclick="markAnnouncementRead('${a.id}')" style="font-size:0.7rem;padding:0.2rem 0.4rem;background:#333">Dismiss</button>` : ''}
        </div>
        <p style="margin:0.3rem 0;font-size:0.85rem;color:#ccc">${esc(a.content)}</p>
        <small style="color:#666">${esc(a.author)} · ${timeAgo(a.created_at)}</small>
      </div>
    `).join('');

    // Show popup for unread
    const unread = data.announcements.filter(a => !a.is_read);
    if (unread.length > 0 && !sessionStorage.getItem('announcements_shown')) {
      sessionStorage.setItem('announcements_shown', 'true');
      unread.forEach(a => {
        showNotification(`📢 ${a.title}: ${a.content.substring(0, 100)}`, 'info');
      });
    }
  } catch (err) {}
}

async function markAnnouncementRead(id) {
  try {
    await api(`/api/announcements/${id}/read`, { method: 'POST' });
    loadAnnouncements();
  } catch (err) {}
}

function showAnnouncementForm() {
  const html = `
    <div class="modal-overlay" id="announcement-modal" onclick="if(event.target===this)this.remove()">
      <div class="modal-box">
        <h2>📢 New Announcement</h2>
        <form onsubmit="postAnnouncement(event)">
          <label for="ann-title">Title</label>
          <input type="text" id="ann-title" required placeholder="Announcement title">
          <label for="ann-content">Message</label>
          <textarea id="ann-content" required placeholder="Write your announcement..." style="width:100%;min-height:80px;padding:0.5rem;background:#0f0f0f;color:#e0e0e0;border:1px solid #333;border-radius:6px;resize:vertical"></textarea>
          <label for="ann-target">Send to</label>
          <select id="ann-target" style="width:100%;padding:0.5rem;background:#0f0f0f;color:#e0e0e0;border:1px solid #333;border-radius:6px" onchange="toggleAnnTarget()">
            <option value="all">Everyone</option>
            <option value="group">Specific Group</option>
            <option value="user">Specific User</option>
          </select>
          <input type="text" id="ann-target-name" placeholder="Group or username" style="display:none;margin-top:0.5rem">
          <div style="display:flex;gap:0.5rem;margin-top:1rem">
            <button type="submit">Post</button>
            <button type="button" onclick="document.getElementById('announcement-modal').remove()" style="background:#333">Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', html);
}

function toggleAnnTarget() {
  const target = document.getElementById('ann-target').value;
  document.getElementById('ann-target-name').style.display = target === 'all' ? 'none' : '';
  document.getElementById('ann-target-name').placeholder = target === 'group' ? 'Group name' : 'Username';
}

async function postAnnouncement(e) {
  e.preventDefault();
  try {
    await api('/api/announcements', {
      method: 'POST',
      body: {
        title: document.getElementById('ann-title').value,
        content: document.getElementById('ann-content').value,
        target_type: document.getElementById('ann-target').value,
        target_name: document.getElementById('ann-target-name').value || null,
      },
    });
    document.getElementById('announcement-modal').remove();
    showNotification('Announcement posted', 'success');
    loadAnnouncements();
  } catch (err) {
    showNotification('Failed: ' + err.message, 'error');
  }
}

// ============================================================
// Weather
// ============================================================
async function loadWeather() {
  try {
    const profile = await api("/api/profile");
    const zip = profile.profile?.zip_code;
    if (!zip) return;

    const data = await api(`/api/weather?zip=${zip}`);
    if (data.error) return;

    const weatherCodes = {
      0: "☀️ Clear",
      1: "🌤️ Mostly Clear",
      2: "⛅ Partly Cloudy",
      3: "☁️ Overcast",
      45: "🌫️ Foggy",
      48: "🌫️ Rime Fog",
      51: "🌦️ Light Drizzle",
      53: "🌦️ Drizzle",
      55: "🌧️ Heavy Drizzle",
      61: "🌧️ Light Rain",
      63: "🌧️ Rain",
      65: "🌧️ Heavy Rain",
      71: "🌨️ Light Snow",
      73: "🌨️ Snow",
      75: "❄️ Heavy Snow",
      80: "🌦️ Light Showers",
      81: "🌧️ Showers",
      82: "⛈️ Heavy Showers",
      95: "⛈️ Thunderstorm",
      96: "⛈️ Hail Storm",
      99: "⛈️ Severe Storm",
    };

    const temp = Math.round(data.current.temperature_2m);
    const code = data.current.weather_code;
    const wind = Math.round(data.current.wind_speed_10m);
    const desc = weatherCodes[code] || "Unknown";

    document.getElementById("weather-display").innerHTML = `
      <div style="font-size:1.5rem">${desc}</div>
      <div style="font-size:2rem;font-weight:bold;margin:0.5rem 0">${temp}°F</div>
      <div style="color:#888">Wind: ${wind} mph</div>
    `;
  } catch (err) {
    console.error("Weather error:", err);
  }
}

// ============================================================
// Chat
// ============================================================
let chatInterval = null;

async function loadChat() {
  if (!token) return;
  try {
    const [msgs, online] = await Promise.all([
      api("/api/chat/messages"),
      api("/api/chat/online"),
    ]);

    const el = document.getElementById("chat-messages");
    el.innerHTML = msgs.messages
      .map(
        (m) => `
      <div style="margin-bottom:0.5rem">
        <strong style="color:#4a9eff">${esc(m.username)}</strong>
        <span style="color:#666;font-size:0.75rem;margin-left:0.5rem">${timeAgo(m.created_at)}</span>
        <div style="font-size:0.9rem">${escapeHtml(m.content)}</div>
      </div>
    `,
      )
      .join("");
    el.scrollTop = el.scrollHeight;

    document.getElementById("chat-online").textContent =
      `Online: ${online.users.map((u) => u.username).join(", ") || "nobody"}`;
  } catch (err) {}
}

async function sendChatMessage() {
  const input = document.getElementById("chat-input");
  const content = input.value.trim();
  if (!content) return;

  try {
    await api("/api/chat/messages", { method: "POST", body: { content } });
    input.value = "";
    loadChat();
  } catch (err) {
    showNotification("Failed to send: " + err.message, "error");
  }
}

function startChatPolling() {
  if (chatInterval) clearInterval(chatInterval);
  chatInterval = setInterval(loadChat, 5000);
}

// Add popup styles dynamically
const popupStyles = document.createElement("style");
popupStyles.textContent = `
  .popup {
    position: absolute;
    background: #1e1e1e;
    border: 1px solid #333;
    border-radius: 4px;
    box-shadow: 0 4px 12px rgba(0,0,0,0.3);
    padding: 4px 0;
    min-width: 150px;
    max-width: 320px;
    z-index: 10000;
    visibility: hidden;
    opacity: 0;
    transition: opacity 0.1s ease;
  }

  .popup.is-active {
    visibility: visible;
    opacity: 1;
  }

  .context-menu-divider {
    height: 1px;
    margin: 4px 0;
    background: #333;
  }

  .context-menu-item {
    padding: 6px 12px;
    cursor: pointer;
    color: #aaa;
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 8px;
    user-select: none;
  }

  .context-menu-item:hover {
    background: #2a2a2a;
    color: #fff;
  }

  .context-menu-item.danger:hover {
    background: #c0392b;
    color: #fff;
  }

  .context-menu-item.has-submenu {
    font-weight: 500;
  }

  .context-submenu {
    padding-left: 24px;
    margin-top: 4px;
    display: none;
  }

  .context-menu-item.has-submenu:hover .context-submenu {
    display: block;
  }

  .submenu-arrow {
    font-size: 10px;
    opacity: 0.6;
  }
`;
document.head.appendChild(popupStyles);

// ============================================================
// Lightning Download Modal
// ============================================================
function showLightningDownload() {
  // Detect platform
  const ua = navigator.userAgent.toLowerCase();
  const isWindows = ua.includes('win');
  const isLinux = ua.includes('linux');
  const isMac = ua.includes('mac');
  const isAndroid = ua.includes('android');

  const html = `
    <div class="modal-overlay" id="lightning-modal" onclick="if(event.target===this)this.remove()">
      <div class="modal-box" style="text-align:center;min-width:350px">
        <h2><i class="bi bi-lightning-charge-fill" style="color:#f0c040"></i> Lightning Sync</h2>
        <p style="color:#888;margin-bottom:1.5rem">Download Lightning to sync your files and folders to your device.</p>
        <div style="display:flex;flex-direction:column;gap:0.75rem">
          <a href="/lightning.apk" download style="display:flex;align-items:center;justify-content:center;gap:0.5rem;padding:0.75rem 1rem;background:${isAndroid ? '#1a3a1a' : '#1a1a2e'};border:1px solid ${isAndroid ? '#27ae60' : '#2a2a2a'};border-radius:8px;color:#fff;text-decoration:none;" onclick="setTimeout(()=>document.getElementById('lightning-modal').remove(),500)">
            <i class="bi bi-phone"></i><span>Android</span>${isAndroid ? '<span style="font-size:0.7rem;background:#27ae60;padding:0.1rem 0.4rem;border-radius:4px;margin-left:0.5rem">Detected</span>' : ''}
          </a>
          <a href="#" style="display:flex;align-items:center;justify-content:center;gap:0.5rem;padding:0.75rem 1rem;background:#1a1a2e;border:1px solid #2a2a2a;border-radius:8px;color:#666;text-decoration:none;pointer-events:none;">
            <i class="bi bi-apple"></i><span>iOS</span><span style="font-size:0.7rem;color:#666;margin-left:auto">Coming soon</span>
          </a>
          <a href="/lightning-windows.zip" download style="display:flex;align-items:center;justify-content:center;gap:0.5rem;padding:0.75rem 1rem;background:${isWindows ? '#1a3a5a' : '#1a1a2e'};border:1px solid ${isWindows ? '#2980b9' : '#2a2a2a'};border-radius:8px;color:#fff;text-decoration:none;" onclick="setTimeout(()=>document.getElementById('lightning-modal').remove(),500)">
            <i class="bi bi-windows"></i><span>Windows</span>${isWindows ? '<span style="font-size:0.7rem;background:#2980b9;padding:0.1rem 0.4rem;border-radius:4px;margin-left:0.5rem">Detected</span>' : ''}
          </a>
          <a href="#" style="display:flex;align-items:center;justify-content:center;gap:0.5rem;padding:0.75rem 1rem;background:#1a1a2e;border:1px solid #2a2a2a;border-radius:8px;color:#666;text-decoration:none;pointer-events:none;">
            <i class="bi bi-apple"></i><span>macOS</span><span style="font-size:0.7rem;color:#666;margin-left:auto">Coming soon</span>
          </a>
          <div style="display:flex;flex-direction:column;gap:0.5rem;padding:0.75rem 1rem;background:${isLinux ? '#1a2e1a' : '#1a1a2e'};border:1px solid ${isLinux ? '#27ae60' : '#2a2a2a'};border-radius:8px;">
            <div style="display:flex;align-items:center;justify-content:center;gap:0.5rem;color:#fff;">
              <i class="bi bi-ubuntu"></i><span>Linux</span>${isLinux ? '<span style="font-size:0.7rem;background:#27ae60;padding:0.1rem 0.4rem;border-radius:4px;margin-left:0.5rem">Detected</span>' : ''}
            </div>
            <div style="display:flex;gap:0.5rem;justify-content:center;margin-top:0.25rem">
              <a href="/lightning-linux.tar.gz" download style="color:#4a9eff;text-decoration:none;font-size:0.85rem;padding:0.3rem 0.6rem;border:1px solid #4a9eff;border-radius:6px;">📦 tar.gz</a>
              <a href="/lightning-linux-install.sh" download style="color:#27ae60;text-decoration:none;font-size:0.85rem;padding:0.3rem 0.6rem;border:1px solid #27ae60;border-radius:6px;">🚀 install.sh</a>
            </div>
          </div>
        </div>
        <button onclick="document.getElementById('lightning-modal').remove()" style="margin-top:1.5rem;background:#333">Close</button>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', html);
}
