import * as Y from "yjs";

const chunkSize = 64 * 1024;
const snapshotInterval = 128;

// 拆分大的粘贴或快照，使单行始终小于 Durable Objects 的 SQLite 行大小上限。
function append(sql, revision, bytes) {
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.slice(offset, offset + chunkSize);
    sql.exec("INSERT INTO changes VALUES (?, ?, ?)", revision, offset, chunk.buffer);
  }
}

function replay(doc, chunks) {
  if (!chunks.length) return;
  const bytes = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  Y.applyUpdate(doc, bytes);
}

export function loadStorage(doc, sql) {
  sql.exec("CREATE TABLE IF NOT EXISTS changes (revision INTEGER, offset INTEGER, data BLOB NOT NULL, PRIMARY KEY (revision, offset)) WITHOUT ROWID");
  let revision = 0;
  let chunks = [];
  for (const row of sql.exec("SELECT revision, data FROM changes ORDER BY revision, offset")) {
    if (row.revision !== revision) {
      replay(doc, chunks);
      chunks = [];
      revision = row.revision;
    }
    chunks.push(new Uint8Array(row.data));
  }
  replay(doc, chunks);

  return {
    exists: revision > 0,
    save(update) {
      revision++;
      if (revision % snapshotInterval === 0) {
        sql.exec("DELETE FROM changes");
        append(sql, revision, Y.encodeStateAsUpdate(doc));
      } else {
        append(sql, revision, update);
      }
    }
  };
}
