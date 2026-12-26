import { gitStream } from "./git-stream.js";
import { normalizeUsername, usernameError } from "../shared/username.js";

const windowMs = 60_000;
const pageSize = 40;
const metadata = "id, author, title, updated";
const noCache = { "Cache-Control": "no-store" };
const json = (value, status = 200) => Response.json(value, { status, headers: noCache });
// 用户消息在握手时就有署名；内部 Yjs 事务仍可能没有连接来源。
const transactionAuthor = txn => normalizeUsername(txn.origin?.state?.author) || "未署名";

export class History {
  constructor(doc, storage, exists) {
    this.doc = doc;
    this.text = doc.getText("markdown");
    this.storage = storage;
    this.sql = storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY, author TEXT NOT NULL, title TEXT NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL, content_id INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS version_content (id INTEGER, part INTEGER, data BLOB NOT NULL, PRIMARY KEY (id, part)) WITHOUT ROWID");
    if (exists && !this.head()) {
      storage.transactionSync(() => this.snapshot("系统", "启用历史时的正文"));
    }
    // 开放版本的最新正文已经保存在 Yjs 日志中。只有需要结束该版本时才复制整篇文档。
    doc.on("beforeTransaction", txn => {
      const head = this.head();
      if (!head || head.content_id !== null) return;
      const author = transactionAuthor(txn);
      if (head.author !== author || Date.now() - head.started >= windowMs) {
        txn.meta.set(this, { id: head.id, source: this.text.toString() });
      }
    });
  }

  head() {
    return this.sql.exec("SELECT * FROM versions ORDER BY id DESC LIMIT 1").toArray()[0];
  }

  add(author, title, contentId = null) {
    const now = Date.now();
    return this.sql.exec("INSERT INTO versions (author,title,started,updated,content_id) VALUES (?,?,?,?,?) RETURNING id",
      author, title, now, now, contentId).one().id;
  }

  seal(id, source) {
    const bytes = new TextEncoder().encode(source);
    const chunk = 64 * 1024;
    for (let start = 0; start < bytes.length; start += chunk) {
      this.sql.exec("INSERT INTO version_content VALUES (?,?,?)", id, start, bytes.slice(start, start + chunk).buffer);
    }
    this.sql.exec("UPDATE versions SET content_id = id WHERE id = ?", id);
  }

  snapshot(author, title) {
    this.seal(this.add(author, title), this.text.toString());
  }

  record(txn) {
    const action = txn.origin?.historyAction;
    if (action) {
      if (action.contentId) this.add(action.author, action.title, action.contentId);
      else this.snapshot(action.author, action.title);
      return;
    }
    if (!txn.changed.has(this.text)) return;
    const previous = txn.meta.get(this);
    if (previous) this.seal(previous.id, previous.source);
    const head = this.head();
    if (head && head.content_id === null) this.sql.exec("UPDATE versions SET updated = ? WHERE id = ?", Date.now(), head.id);
    else this.add(transactionAuthor(txn), "自动记录");
  }

  finish() {
    const head = this.head();
    if (head?.content_id === null) this.storage.transactionSync(() => this.seal(head.id, this.text.toString()));
    return head.id;
  }

  source(contentId) {
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let source = "";
    for (const row of this.sql.exec("SELECT data FROM version_content WHERE id = ? ORDER BY part", contentId)) {
      source += decoder.decode(row.data, { stream: true });
    }
    return source + decoder.decode();
  }

  async respond(request, suffix) {
    if (request.method === "GET" && !suffix) {
      const before = Number(new URL(request.url).searchParams.get("before"));
      const head = this.finish();
      const rows = this.sql.exec("SELECT " + metadata + " FROM versions WHERE id < ? ORDER BY id DESC LIMIT ?",
        before > 0 ? before : head + 1, pageSize + 1).toArray();
      return json({ head, versions: rows.slice(0, pageSize), more: rows.length > pageSize });
    }
    if (request.method === "GET" && suffix === "git") {
      return gitStream(this, this.finish());
    }
    if (request.method === "GET" && /^[1-9]\d*$/.test(suffix)) {
      const row = this.sql.exec("SELECT content_id FROM versions WHERE id = ?", Number(suffix)).toArray()[0];
      if (!row) return json({ error: "找不到这个版本" }, 404);
      if (row.content_id === null) this.finish();
      return json({ source: this.source(row.content_id ?? Number(suffix)) });
    }
    if (request.method !== "POST" || (suffix && suffix !== "restore")) return json({ error: "无效的操作" }, 404);
    let body;
    try { body = await request.json(); } catch { return json({ error: "请求格式错误" }, 400); }
    const author = normalizeUsername(body?.author);
    if (!author) return json({ error: usernameError }, 400);
    const head = this.head();
    if (body.head !== head.id || head.content_id === null || body.expected !== this.text.toString()) {
      return json({ error: "正文或版本已更新，请刷新历史后再操作。" }, 409);
    }
    if (!suffix) {
      if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 100) return json({ error: "请输入 1 到 100 个字的版本说明" }, 400);
      this.add(author, body.title.trim(), head.content_id);
    } else {
      if (!Number.isSafeInteger(body.target)) return json({ error: "无效的版本号" }, 400);
      const target = this.sql.exec("SELECT content_id FROM versions WHERE id = ?", body.target).toArray()[0];
      if (!target) return json({ error: "找不到这个版本" }, 404);
      const source = this.source(target.content_id);
      if (source === body.expected) return json({ error: "当前正文与这个版本相同" }, 409);
      this.doc.transact(() => {
        this.text.delete(0, this.text.length);
        this.text.insert(0, source);
      }, { historyAction: { author, title: "恢复至 v" + body.target, contentId: target.content_id } });
    }
    return json({ id: this.head().id }, 201);
  }
}
