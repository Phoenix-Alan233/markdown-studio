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
