const $ = id => document.getElementById(id);

export function bindDirectory(getCurrent, lock) {
  const dialog = $("directory-dialog"), search = $("directory-search"), list = $("directory-list");
  const home = $("directory-home");
  const more = $("directory-more"), status = $("directory-status"), toggle = $("directory-toggle"), note = $("directory-current-note");
  const rows = new Map();
  let cursor = null, listed = null, saving = false, searchTimer;
  let listVersion = 0, membershipVersion = 0;
  let pollTimer, polling = false, loading = false;

  function visible() { return dialog.open || !home.hidden; }

  async function api(path, method = "GET") {
    const response = await fetch(path, { method, cache: "no-store" });
    if (response.status === 401) { lock(); throw Error("请重新解锁编辑"); }
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw Error(error.error || "目录暂时无法使用，请刷新后重试。");
    }
    return response.json();
  }

  function createRow(doc) {
    const link = document.createElement("a"), name = document.createElement("span"), id = document.createElement("small");
    link.href = "/d/" + encodeURIComponent(doc.id);
    link.dataset.id = doc.id;
    name.textContent = doc.title;
    // 同名草稿很常见，短编号可以帮助协作者选中同一份文档。
    id.textContent = doc.id.slice(0, 8);
    if (doc.id === getCurrent()?.id) link.setAttribute("aria-current", "page");
    link.append(name, id);
    rows.set(doc.id, link);
    return link;
  }

  function page(query, before) {
    const params = new URLSearchParams({ q: query });
    if (before) params.set("cursor", before);
    return api("/api/directory?" + params);
  }

  function showListStatus(query) {
    const message = rows.size ? "" : (query ? "找不到匹配的文档。" : "目录里还没有文档。");
    if (status.textContent !== message) status.textContent = message;
  }

  async function loadPage(append = false) {
    clearTimeout(searchTimer);
    searchTimer = null;
    const version = ++listVersion;
    const query = search.value.trim();
    if (!append) {
      cursor = null;
      rows.clear();
      list.replaceChildren();
    }
    loading = true;
    more.disabled = true;
    more.hidden = !cursor;
    status.textContent = "正在读取目录…";
    try {
      const result = await page(query, cursor);
      if (!visible() || version !== listVersion) return;
      for (const doc of result.documents) {
        if (!rows.has(doc.id)) list.append(createRow(doc));
      }
      cursor = result.nextCursor;
      showListStatus(query);
    } catch (e) {
      if (visible() && version === listVersion) status.textContent = errorMessage(e);
    } finally {
      if (version === listVersion) { more.hidden = !cursor; more.disabled = false; loading = false; }
    }
  }

  function reconcile(docs) {
    const kept = new Set(docs.map(doc => doc.id));
    const top = home.getBoundingClientRect().top;
    const anchor = home.scrollTop > 0 && [...list.children].find(row => kept.has(row.dataset.id) && row.getBoundingClientRect().bottom > top);
    const anchorTop = anchor && anchor.getBoundingClientRect().top;
    for (const [id, row] of rows) {
      if (!kept.has(id)) { row.remove(); rows.delete(id); }
    }
    let next = list.firstElementChild;
    for (const doc of docs) {
      const row = rows.get(doc.id) ?? createRow(doc);
      if (row.firstChild.textContent !== doc.title) row.firstChild.textContent = doc.title;
      if (row !== next) list.insertBefore(row, next);
      next = row.nextElementSibling;
    }
    if (anchor) home.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
  }

  async function pollHome() {
    if (home.hidden || document.hidden || loading || polling || searchTimer) return;
    polling = true;
    const version = listVersion, query = search.value.trim();
    const lastId = list.lastElementChild?.dataset.id;
    const docs = [];
    let before = null;
    try {
      // 读到此前已经展示的位置。新增条目挤到下一页时，保留用户已翻到的末行。
      do {
        const result = await page(query, before);
        if (home.hidden || document.hidden || version !== listVersion) return;
        const end = cursor ? result.documents.findIndex(doc => doc.id === lastId) : -1;
        if (end >= 0) {
          docs.push(...result.documents.slice(0, end + 1));
          before = end + 1 < result.documents.length || result.nextCursor ? cursor : null;
          break;
        }
        docs.push(...result.documents);
        before = result.nextCursor;
      } while (before && lastId && (!cursor || Number(before) > Number(cursor)));
      reconcile(docs);
      cursor = before;
      more.hidden = !cursor;
      showListStatus(query);
    } catch (e) {
      if (!home.hidden && version === listVersion) status.textContent = errorMessage(e);
    } finally { polling = false; }
  }

  function errorMessage(error) {
    return error instanceof TypeError ? "无法连接服务器，请联网后刷新目录。" : error.message;
  }

  function setMembership(value) {
    listed = value;
    toggle.textContent = listed ? "移出目录" : "加入目录";
    toggle.disabled = false;
    note.textContent = listed ? "移出后仍可用原链接打开，正文和版本历史都会保留。" : "加入后，访客也能从首页找到并预览这份文档。";
  }

  async function loadMembership() {
    const version = ++membershipVersion;
    const doc = getCurrent();
    $("directory-current").hidden = !doc;
    listed = null;
    toggle.disabled = true;
    if (!doc) return;
    $("directory-current-title").textContent = doc.title;
    if (saving) return;
    note.textContent = "正在读取收录状态…";
    try {
      const result = await api("/api/documents/" + doc.id + "/listing");
      if (dialog.open && version === membershipVersion) setMembership(result.listed);
    } catch (e) {
      if (dialog.open && version === membershipVersion) note.textContent = errorMessage(e);
    }
  }

  toggle.onclick = async () => {
    const doc = getCurrent();
    if (!doc || listed === null || saving) return;
    const wasListed = listed;
    saving = true;
    toggle.disabled = true;
    note.textContent = "正在保存…";
    try {
      const result = await api("/api/documents/" + doc.id + "/listing", wasListed ? "DELETE" : "PUT");
      if (dialog.open) {
        setMembership(result.listed);
        note.textContent = result.listed ? "已加入目录，访客可以从首页打开这份文档。" : "已移出目录。正文和版本历史已保留，原链接仍然有效。";
        loadPage();
      }
    } catch (e) {
      if (dialog.open) {
        setMembership(wasListed);
        note.textContent = errorMessage(e);
      }
    } finally { saving = false; }
  };

  function refresh() {
    if (dialog.open) loadMembership();
    loadPage();
  }
  $("directory").onclick = () => {
    dialog.showModal();
    refresh();
  };
  $("directory-close").onclick = () => dialog.close();
  $("directory-refresh").onclick = refresh;
  more.onclick = () => loadPage(true);
  search.oninput = () => {
    ++listVersion;
    more.hidden = true;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadPage, 180);
  };
  function clear() {
    home.hidden = true;
    clearTimeout(searchTimer);
    clearInterval(pollTimer);
    window.removeEventListener("focus", pollHome);
    window.removeEventListener("online", pollHome);
    document.removeEventListener("visibilitychange", pollHome);
    ++listVersion;
    ++membershipVersion;
    rows.clear();
    loading = false;
    cursor = null;
    listed = null;
    list.replaceChildren();
    search.value = "";
    status.textContent = "";
    note.textContent = "";
    more.hidden = true;
    $("directory-current-title").textContent = "";
  }
  dialog.addEventListener("close", () => {
    if (!dialog.open) clear();
  });
  function showHome() {
    if (!home.hidden) return;
    home.append($("directory-panel"));
    $("new-label").textContent = "新建共享文档";
    home.querySelector(".directory-head").append($("new"));
    home.hidden = false;
    loadPage();
    pollTimer = setInterval(pollHome, 12_000);
    window.addEventListener("focus", pollHome);
    window.addEventListener("online", pollHome);
    document.addEventListener("visibilitychange", pollHome);
  }
  return { showHome, clear };
}
