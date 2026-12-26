import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import * as Y from "yjs";
import { History } from "../server/history.js";
import { loadStorage } from "../server/storage.js";

function openPad(db) {
  const sql = { exec(query, ...params) {
    const rows = db.prepare(query).all(...params.map(p => p instanceof ArrayBuffer ? new Uint8Array(p) : p));
    return Object.assign(rows, { toArray: () => rows, one: () => rows[0] });
  } };
  const storage = { sql, transactionSync(callback) {
    db.exec("BEGIN");
    try { callback(); db.exec("COMMIT"); }
    catch (e) { db.exec("ROLLBACK"); throw e; }
  } };
  const doc = new Y.Doc();
  const current = loadStorage(doc, sql);
  const history = new History(doc, storage, current.exists);
  doc.on("update", (update, origin, doc, txn) => storage.transactionSync(() => {
    current.save(update);
    history.record(txn);
  }));
  return { doc, history, edit(author, value) {
    doc.transact(() => history.text.insert(history.text.length, value), { state: { author } });
  } };
}

test("跨越 Yjs 压缩和重启后，逐作者的正文和未结束的版本都能恢复", () => {
  const db = new DatabaseSync(":memory:");
  const pad = openPad(db);
  const initial = "\ufeff文".repeat(20000);
  pad.doc.transact(() => pad.history.text.insert(0, initial), { historyAction: { author: "甲", title: "创建文档" } });
  for (let i = 0; i < 130; i++) pad.edit("甲", "A");
  const second = pad.history.text.toString();
  pad.edit("乙", "B");
  assert.equal(pad.history.head().content_id, null);
  assert.equal(db.prepare("SELECT MIN(revision) AS first FROM changes").get().first, 128);
  const resumed = openPad(db);
  assert.equal(resumed.history.finish(), 3);
  assert.deepEqual([1, 2, 3].map(id => resumed.history.source(id)), [initial, second, second + "B"]);
  db.close();
});

test("同一作者在下一分钟继续编辑时，早先的版本保持原样", () => {
  const db = new DatabaseSync(":memory:");
  const pad = openPad(db);
  pad.edit("甲", "旧");
  db.exec("UPDATE versions SET started = started - 61000 WHERE id = 1");
  pad.edit("甲", "稿");
  assert.equal(pad.history.finish(), 2);
  assert.equal(pad.history.source(1), "旧");
  assert.equal(pad.history.source(2), "旧稿");
  db.close();
});

test("历史写入要求合法署名，恢复后保留先前版本的原作者", async () => {
  const db = new DatabaseSync(":memory:");
  const { history, edit } = openPad(db);
  edit("旧作者", "第一版");
  history.finish();
  edit("新作者", "补充");
  history.finish();
  function write(suffix, author) {
    return history.respond(new Request("https://example.test/", {
      method: "POST",
      body: JSON.stringify({ author, head: history.head().id, expected: history.text.toString(), title: "校对", target: 1 })
    }), suffix);
  }
  assert.equal((await write("", undefined)).status, 400);
  assert.equal((await write("restore", "甲\n乙")).status, 400);
  assert.equal(history.head().id, 2);
  assert.equal((await write("", "  审校员  ")).status, 201);
  assert.equal(history.head().author, "审校员");
  assert.equal((await write("restore", "🙂")).status, 201);
  assert.equal(history.head().author, "🙂");
  assert.equal(history.text.toString(), "第一版");
  assert.equal(db.prepare("SELECT author FROM versions WHERE id = 1").get().author, "旧作者");
  db.close();
});

test("无连接来源的内部事务仍可落盘，随后用户编辑另起版本", () => {
  const db = new DatabaseSync(":memory:");
  const { history, edit } = openPad(db);
  history.text.insert(0, "内部变更");
  assert.equal(history.head().author, "未署名");
  edit("用户甲", "补充");
  assert.equal(history.head().author, "用户甲");
  assert.equal(history.source(1), "内部变更");
  assert.equal(history.text.toString(), "内部变更补充");
  db.close();
});

test("回退拒绝过期确认和相同正文，回退前的版本可以再次恢复", async () => {
  const db = new DatabaseSync(":memory:");
  const { history, edit } = openPad(db);
  function restore(target, head, expected) {
    return history.respond(new Request("https://example.test/", {
      method: "POST", body: JSON.stringify({ target, head, expected, author: "甲" })
    }), "restore");
  }
  try {
    edit("甲", "初稿");
    const first = history.finish();
    edit("乙", "，修订");
    const second = history.finish();
    edit("乙", "，补充");
    const latest = history.finish();
    assert.equal((await restore(first, second, "初稿，修订")).status, 409);
    assert.equal(history.text.toString(), "初稿，修订，补充");
    assert.equal((await restore(first, latest, "初稿，修订，补充")).status, 201);
    const reverted = history.head().id;
    assert.equal(history.text.toString(), "初稿");
    assert.equal((await restore(first, reverted, "初稿")).status, 409);
    assert.equal(history.head().id, reverted);
    assert.equal((await restore(latest, reverted, "初稿")).status, 201);
    assert.equal(history.text.toString(), "初稿，修订，补充");
  } finally { db.close(); }
});
