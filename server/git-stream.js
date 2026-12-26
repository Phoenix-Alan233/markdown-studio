const encoder = new TextEncoder();

// 固定导出开始时的版本号，每次读取一个版本，避免导出时把整份历史载入 Worker 内存。
export function gitStream(history, head) {
  let id = 1;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode("feature done\n")); },
    pull(controller) {
      if (id > head) {
        controller.enqueue(encoder.encode("done\n"));
        controller.close();
        return;
      }
      const row = history.sql.exec("SELECT author,title,updated,content_id FROM versions WHERE id = ?", id++).one();
      const name = row.author.replace(/[<>\x00-\x1F\x7F]/g, "").trim() || "未署名";
      const message = encoder.encode(row.title + "\n");
      const content = encoder.encode(history.source(row.content_id));
      const header = "commit refs/heads/main\ncommitter " + name + " <editor@markdown.invalid> " + Math.floor(row.updated / 1000) + " +0000\ndata " + message.length + "\n";
      controller.enqueue(encoder.encode(header));
      controller.enqueue(message);
      controller.enqueue(encoder.encode("\nM 100644 inline document.md\ndata " + content.length + "\n"));
      if (content.length) controller.enqueue(content);
      controller.enqueue(encoder.encode("\n\n"));
    }
  });
  return new Response(stream, { headers: {
    "Content-Type": "application/octet-stream", "Cache-Control": "no-store",
    "Content-Disposition": 'attachment; filename="document.gitstream"'
  } });
}
