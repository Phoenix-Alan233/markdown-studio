import { DurableObject } from "cloudflare:workers";

const pageSize = 30;
const normalize = title => title.normalize("NFC").toLowerCase();

export class SharedDirectory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS documents (entry INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, version INTEGER NOT NULL, title TEXT, search_title TEXT)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS listed_entries ON documents(entry) WHERE title IS NOT NULL");
  }

  updateListing(id, version, title) {
    // 移出时保留版本号，防止更早的重命名请求在网络重试后把文档加回来。
    this.sql.exec(
      `INSERT INTO documents(id, version, title, search_title) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET version = excluded.version, title = excluded.title, search_title = excluded.search_title
       WHERE excluded.version > documents.version`,
      id, version, title, title === null ? null : normalize(title)
    );
  }

  list(query, before) {
    const rows = this.sql.exec(
      `SELECT entry, id, title FROM documents
       WHERE title IS NOT NULL AND entry < ? AND instr(search_title, ?) > 0
       ORDER BY entry DESC LIMIT ?`,
      before, normalize(query.trim()), pageSize + 1
    ).toArray();
    const page = rows.slice(0, pageSize);
    return {
      documents: page.map(({ id, title }) => ({ id, title })),
      nextCursor: rows.length > pageSize ? String(page.at(-1).entry) : null
    };
  }
}

export const directoryOf = env => env.DIRECTORY.getByName("shared");

export async function listDocuments(url, env) {
  const query = url.searchParams.get("q") ?? "";
  const cursor = url.searchParams.get("cursor");
  const before = cursor === null ? Number.MAX_SAFE_INTEGER : Number(cursor);
  const headers = { "Cache-Control": "private, no-store" };
  if (query.length > 256 || !Number.isSafeInteger(before) || before < 1 || (cursor !== null && String(before) !== cursor)) {
    return Response.json({ error: "搜索词过长或分页位置无效" }, { status: 400, headers });
  }
  return Response.json(await directoryOf(env).list(query, before), { headers });
}
