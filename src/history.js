import { diffLines } from "diff";

const $ = id => document.getElementById(id);
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" });

function paintDiff(element, before, after) {
  if (before === after) { element.textContent = "两个版本的正文相同"; return; }
  const parts = diffLines(before, after, { timeout: 200 }) ||
    [{ value: before, removed: true }, { value: after, added: true }];
  const blocks = [];
  for (const part of parts) {
    if (!part.value) continue;
    const lines = part.value.split("\n");
    const endsInNewline = !lines.at(-1);
    if (endsInNewline) lines.pop();
    const mark = part.added ? "+" : part.removed ? "−" : " ";
    if (mark === " " && lines.length > 7) lines.splice(3, lines.length - 6, "⋯ " + (lines.length - 6) + " 行未变 ⋯");
    const block = document.createElement("span");
    block.className = part.added ? "diff-add" : part.removed ? "diff-del" : "";
    block.textContent = lines.map(line => mark + " " + line).join("\n") + "\n";
    if (!endsInNewline && mark !== " ") block.textContent += "  （文件末尾没有换行）\n";
    blocks.push(block);
  }
  element.replaceChildren(...blocks);
}

export function bindHistory(id, author, currentText, online) {
  const root = "/api/documents/" + id + "/history";
  const dialog = $("history-dialog");
  const controls = $("history-controls");
  let versions = [], head, selected, confirming = false, hasMore = false;

  async function api(path, body) {
    const options = { cache: "no-store" };
    if (body) {
      if (!online()) throw Error("协作连接已断开，请重连后再保存或恢复。");
      options.method = "POST";
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify({ ...body, author: author(), head, expected: currentText() });
    }
    const response = await fetch(root + path, options);
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "暂时无法读取历史");
    return result;
  }

  async function run(action) {
    if (controls.disabled) return;
    controls.disabled = true;
    $("history-status").textContent = "正在读取…";
    try {
      const message = await action();
      $("history-status").textContent = message || "";
    } catch (e) {
      $("history-status").textContent = e instanceof TypeError ? "无法连接，请检查网络后刷新历史。" : e.message;
    } finally { controls.disabled = false; }
  }

  function cancelRestore() {
    confirming = false;
    $("history-restore").textContent = "恢复此版本";
    $("restore-cancel").hidden = true;
  }

  function drawList() {
    $("version-list").replaceChildren(...versions.map(v => {
      const button = document.createElement("button");
      const title = document.createElement("strong"), byline = document.createElement("small");
      title.textContent = "v" + v.id + " · " + v.title;
      byline.textContent = v.author + " · " + date.format(v.updated);
      button.append(title, byline);
      button.setAttribute("aria-pressed", String(v.id === selected));
      button.onclick = () => run(() => select(v.id));
      return button;
    }));
    $("history-more").hidden = !hasMore;
  }

  function drawBases(base) {
    const choices = versions.filter(v => v.id !== selected).map(v => new Option("v" + v.id + " · " + v.title, v.id));
    if (base > 0 && !versions.some(v => v.id === base)) choices.push(new Option("v" + base, base));
    choices.push(new Option("空白文档", 0));
    $("history-base").replaceChildren(...choices);
    $("history-base").value = String(base);
  }

  async function drawContent() {
    cancelRestore();
    const base = Number($("history-base").value);
    const diff = $("history-view").value === "diff";
    $("base-label").hidden = !diff;
    $("version-text").replaceChildren();
    $("history-restore").hidden = true;
    const [target, previous] = await Promise.all([
      api("/" + selected), diff && base ? api("/" + base) : { source: "" }
    ]);
    if (diff) paintDiff($("version-text"), previous.source, target.source);
    else $("version-text").textContent = target.source || "（空文档）";
    $("history-restore").hidden = selected === head || target.source === currentText();
  }

  async function select(id) {
    selected = id;
    const v = versions.find(v => v.id === id);
    $("version-heading").textContent = "v" + id + " · " + v.title;
    drawList();
    drawBases(id - 1);
    await drawContent();
  }

  async function refresh() {
    const page = await api("");
    head = page.head;
    versions = page.versions;
    hasMore = page.more;
    await select(head);
  }

  $("history").onclick = () => {
    if (dialog.open) return;
    dialog.showModal();
    run(refresh);
  };
  $("history-close").onclick = () => dialog.close();
  $("history-refresh").onclick = () => run(refresh);
  $("history-more").onclick = () => run(async () => {
    const page = await api("?before=" + versions.at(-1).id);
    versions.push(...page.versions);
    hasMore = page.more;
    drawList();
    drawBases(Number($("history-base").value));
  });
  $("history-view").onchange = $("history-base").onchange = () => run(drawContent);
  $("git-export").href = root + "/git";
  $("checkpoint").onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const saved = await api("", { title: $("commit-title").value });
      $("commit-title").value = "";
      await refresh();
      return "已保存 v" + saved.id;
    });
  };
  $("history-restore").onclick = () => {
    if (!confirming) {
      confirming = true;
      $("history-restore").textContent = "确认恢复 v" + selected;
      $("restore-cancel").hidden = false;
      $("history-status").textContent = "恢复后，所有协作者将看到该版本。当前正文仍可在历史中查看。";
      return;
    }
    run(async () => {
      cancelRestore();
      const saved = await api("/restore", { target: selected });
      await refresh();
      return "已恢复并记录为 v" + saved.id;
    });
  };
  $("restore-cancel").onclick = () => { cancelRestore(); $("history-status").textContent = ""; };
}
