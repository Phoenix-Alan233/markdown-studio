import "./style.css";
import * as Y from "yjs";
import YProvider from "y-partyserver/provider";
import { IndexeddbPersistence } from "y-indexeddb";
import { bindHistory } from "./history.js";
import { bindDirectory } from "./directory.js";
import { documentTitle } from "../shared/document-title.js";
import { normalizeUsername } from "../shared/username.js";
import { mountEditor } from "./editor.js";
import { renderPreview } from "./preview.js";
import { bindAccess, getExpiry } from "./access.js";

const $ = id => document.getElementById(id);
const siteName = $("site-name").textContent;
const atHome = location.pathname === "/";
document.body.classList.toggle("home", atHome);
const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const palette = ["#414e94", "#b45f42", "#5774a0", "#94638e", "#887334"];
const color = palette[crypto.getRandomValues(new Uint8Array(1))[0] % palette.length];
const usernameKey = "pad:username";
function savedUsername() {
  const chosen = localStorage.getItem(usernameKey);
  if (chosen !== null) return normalizeUsername(chosen);
  // 旧版在同一字段保存自选名字和自动生成的“作者 ab12”。
  const previous = normalizeUsername(localStorage.getItem("pad:name"));
  if (!previous || /^作者 [0-9a-f]{4}$/.test(previous)) return "";
  localStorage.setItem(usernameKey, previous);
  return previous;
}
let name = savedUsername();
let currentId, sharedText, provider, editor;
let editable = false, expiry = 0, expiryTimer, checking = false, sessionVersion = 0;
let recent = [];
try { recent = JSON.parse(localStorage.getItem("pad:recent") || "[]").filter(x => validId.test(x.id)); } catch { /* 忽略旧格式的本机列表。 */ }
let title = "";
let noticeTimer;
const directory = bindDirectory(() => editable && editor ? { id: currentId, title } : null, lock);

function notify(message) {
  clearTimeout(noticeTimer);
  $("notice").textContent = message;
  $("notice").hidden = false;
  noticeTimer = setTimeout(() => { $("notice").hidden = true; }, 3300);
}

function drawRecent() {
  if (!editable) { $("recents").replaceChildren(); return; }
  const nodes = recent.map(doc => {
    const link = document.createElement("a");
    link.href = "/d/" + doc.id;
    link.textContent = doc.title;
    if (doc.id === currentId) link.setAttribute("aria-current", "page");
    return link;
  });
  $("recents").replaceChildren(...nodes);
}

function remember(value) {
  title = value;
  $("doc-title").textContent = title;
  document.title = title + " · " + siteName;
  recent = [{ id: currentId, title }, ...recent.filter(x => x.id !== currentId)].slice(0, 25);
  localStorage.setItem("pad:recent", JSON.stringify(recent));
  drawRecent();
}

async function createDocument(template, file) {
  const options = { method: "POST", headers: { "X-Pad-Author": encodeURIComponent(name) } };
  if (file) {
    if (file.size > 1024 * 1024) throw Error("导入文件请小于或等于 1 MiB");
    options.headers["Content-Type"] = "text/markdown; charset=utf-8";
    options.body = file;
  }
  const result = await fetch("/api/documents?template=" + template, options);
  if (result.status === 401) { lock(); throw Error("请重新解锁编辑"); }
  if (!result.ok) throw Error("文档创建失败，请检查连接后重试");
  return (await result.json()).id;
}

function setMode(mode) {
  if (!editable) mode = "preview";
  $("workspace").dataset.mode = mode;
  document.querySelectorAll(".modes button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
}

function showIdentity() {
  $("name").textContent = name;
  $("avatar").textContent = [...name][0] || "";
  provider?.awareness.setLocalStateField("user", { name, color, colorLight: color + "33" });
}

function showStatus(state, linked) {
  $("status").textContent = state;
  $("dot").classList.toggle("online", linked);
  $("history").disabled = !editable || !linked;
  if (!linked) $("people").textContent = "";
}

function showPeers() {
  if (!provider?.synced) return;
  const users = [...provider.awareness.getStates().values()].filter(p => p.user);
  $("people").textContent = users.length + " 人在线";
  $("people").title = users.map(p => String(p.user.name || "作者").slice(0, 24)).join("、");
}

function updatePreview() {
  if (editable) drawSource(sharedText.toString());
}

function drawSource(source) {
  renderPreview($("preview"), source);
  const heading = documentTitle(source);
  if (heading !== title) remember(heading);
  $("lines").textContent = (source.match(/\n/g)?.length + 1 || 1) + " 行";
  $("chars").textContent = [...source].length + " 字符";
}

async function openDocument(id) {
  currentId = id;
  const doc = new Y.Doc();
  const cache = new IndexeddbPersistence("pad:" + id, doc);
  await cache.whenSynced;
  let result;
  try { result = await fetch("/api/documents/" + id, { cache: "no-store" }); }
  catch { if (!doc.getMap("meta").has("created")) throw Error("无法连接，请联网后重新打开"); }
  if (!editable || result?.status === 401) { if (editable) lock(); return; }
  if (result && !result.ok) throw Error(result.status === 404 ? "文档不存在，请检查链接或新建文档" : "暂时无法打开文档");

  sharedText = doc.getText("markdown");
  provider = new YProvider(location.host, id, doc, {
    party: "pad", connect: false, disableBc: true,
    params: () => ({ username: name }),
    protocol: location.protocol === "https:" ? "wss" : "ws"
  });
  bindHistory(id, () => name, () => sharedText.toString(), () => provider.synced);
  showIdentity();
  let mounted = false;
  function openEditor() {
    if (mounted || !editable) return;
    mounted = true;
    editor = mountEditor($("editor"), sharedText, provider.awareness);
    let frame = 0;
    sharedText.observe(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updatePreview);
    });
    updatePreview();
    $("share").disabled = false;
    $("export").disabled = false;
  }
  provider.on("status", ({ status }) => {
    if (!editable) return;
    if (status === "connected") showStatus("正在同步", false);
    else showStatus(status === "connecting" && !doc.getMap("meta").has("created") ? "正在连接" : "等待重连", false);
  });
  provider.on("sync", synced => {
    if (synced && editable) {
      openEditor();
      showStatus("已连接", true);
      showPeers();
    }
  });
  provider.awareness.on("change", showPeers);
  provider.on("connection-close", () => { if (navigator.onLine) checkSession(); });
  if (doc.getMap("meta").has("created")) openEditor();
  await provider.connect();
}

function toggleMenu(open) {
  $("rail").classList.toggle("open", open);
  $("scrim").hidden = !open;
  $("menu").setAttribute("aria-expanded", String(open));
}
$("menu").onclick = () => toggleMenu(true);
$("scrim").onclick = () => toggleMenu(false);
document.addEventListener("keydown", event => { if (event.key === "Escape" && !document.querySelector("dialog[open]")) toggleMenu(false); });
document.querySelectorAll(".modes button").forEach(b => { b.onclick = () => setMode(b.dataset.mode); });
const narrow = matchMedia("(max-width: 760px)");
setMode(narrow.matches ? "edit" : "split");
narrow.addEventListener("change", event => { toggleMenu(false); setMode(event.matches ? "edit" : "split"); });
$("new").onclick = async () => {
  $("new").disabled = true;
  try { location.assign("/d/" + await createDocument(atHome ? "shared" : "blank")); }
  catch (e) { notify(e.message); $("new").disabled = false; }
};
$("import").onclick = () => $("file").click();
$("file").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  try { location.assign("/d/" + await createDocument("import", file)); }
  catch (e) { notify(e.message); }
  event.target.value = "";
};
$("export").onclick = () => {
  const url = URL.createObjectURL(new Blob([sharedText.toString()], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.download = (title.replace(/[\\/:*?"<>|]/g, "-") || "文档") + ".md";
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$("share").onclick = () => {
  $("share-url").value = location.origin + "/d/" + currentId;
  $("copy").textContent = "复制链接";
  $("share-dialog").showModal();
};
$("copy").onclick = async () => {
  $("share-url").select();
  try { await navigator.clipboard.writeText($("share-url").value); $("copy").textContent = "已复制"; }
  catch { notify("链接已选中，可以手动复制"); }
};
function openUsernameForm() {
  $("name-title").textContent = editable ? "修改协作用户名" : "设置协作用户名";
  $("name-cancel").textContent = editable ? "取消" : "稍后设置";
  $("name-submit").textContent = editable ? "保存" : "开始协作";
  $("name-input").value = name;
  $("name-input").setCustomValidity("");
  $("name-dialog").showModal();
  $("name-input").select();
}
$("profile").onclick = openUsernameForm;
$("name-input").oninput = event => event.target.setCustomValidity("");
$("name-cancel").onclick = () => $("name-dialog").close();
$("name-form").onsubmit = event => {
  event.preventDefault();
  const field = $("name-input");
  const value = normalizeUsername(field.value);
  if (!value) {
    field.setCustomValidity("请输入有效的用户名，不能只填写空格。");
    field.reportValidity();
    return;
  }
  localStorage.setItem(usernameKey, value);
  name = value;
  $("name-dialog").close();
  resumeSession(expiry);
  showIdentity();
};
window.addEventListener("storage", event => {
  if (event.key !== usernameKey) return;
  name = savedUsername();
  resumeSession(expiry);
  showIdentity();
});
async function showPublic() {
  setMode("preview");
  showStatus("只读预览", false);
  const result = await fetch("/api/documents/" + currentId + "/preview", { cache: "no-store" });
  if (!result.ok) throw Error(result.status === 404 ? "文档不存在，请检查链接" : "暂时无法读取正文");
  const { source } = await result.json();
  drawSource(source);
  $("share").disabled = false;
}

function setSession(value) {
  ++sessionVersion;
  expiry = value > Date.now() ? value : 0;
  clearTimeout(expiryTimer);
  if (expiry) expiryTimer = setTimeout(lock, expiry - Date.now());
  editable = Boolean(expiry && name);
  document.body.classList.toggle("can-edit", editable);
  $(atHome ? "home-unlock" : "unlock").textContent = expiry && !name ? "设置用户名" : "解锁编辑";
  drawRecent();
}

function resumeSession(value) {
  const wasEditable = editable;
  setSession(value);
  if (!atHome && wasEditable !== editable) location.reload();
}

function lock() {
  const wasEditable = editable;
  setSession(0);
  if ($("name-dialog").open) $("name-dialog").close();
  if (!wasEditable) return;
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  if (atHome) { toggleMenu(false); return; }
  directory.clear();
  provider?.disconnect();
  editor?.destroy();
  $("preview").replaceChildren();
  $("version-text").replaceChildren();
  showPublic().catch(() => showStatus("请联网后刷新预览，本机草稿将在下次解锁后同步", false));
}

async function checkSession() {
  if (checking) return;
  if (expiry && Date.now() >= expiry) lock();
  const version = sessionVersion;
  checking = true;
  try {
    const next = await getExpiry();
    if (version !== sessionVersion || next === expiry) return;
    if (next > Date.now()) resumeSession(next);
    else if (expiry) lock();
  }
  catch { /* 已打开的编辑器允许在会话期限内离线写作。 */ }
  finally { checking = false; }
}

async function start() {
  const showLogin = bindAccess(lock, expires => {
    resumeSession(expires);
    if (!name) openUsernameForm();
  }, notify);
  $("unlock").onclick = $("home-unlock").onclick = () => {
    if (expiry > Date.now() && !name) openUsernameForm();
    else showLogin();
  };
  showIdentity();
  if (atHome) {
    $("doc-title").textContent = siteName;
    document.title = "共享文档 · " + siteName;
    $("directory-home-link").setAttribute("aria-current", "page");
    directory.showHome();
  } else {
    currentId = location.pathname.match(/^\/d\/([^/]+)\/?$/)?.[1];
    if (!validId.test(currentId)) throw Error("文档地址无效，请检查链接");
  }
  const version = sessionVersion;
  const currentExpiry = await getExpiry().catch(() => 0);
  if (version === sessionVersion) setSession(currentExpiry);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkSession(); });
  window.addEventListener("online", checkSession);
  if (atHome) return;
  if (!editable) return showPublic();
  setMode(narrow.matches ? "edit" : "split");
  await openDocument(currentId);
}
start().catch(e => {
  if (atHome) {
    notify(e.message);
    return;
  }
  showStatus(e.message, false);
  $("doc-title").textContent = "无法打开文档";
});
