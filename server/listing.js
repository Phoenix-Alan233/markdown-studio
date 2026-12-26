import { documentTitle } from "../shared/document-title.js";

const key = "directory-listing";

// 正文和目录保存在不同的 Durable Object。先在文档中持久化变更，再将同一版本发送给目录；
// 休眠或请求失败后，alarm 可以安全地重试。未加入过目录的文档不会向目录发送数据。
export class DocumentListing {
  constructor(storage, publish, schedule) {
    this.storage = storage;
    this.publish = publish;
    this.schedule = schedule;
    this.state = storage.kv.get(key);
  }

  get listed() { return this.state?.title != null; }

  stage(title) {
    const previous = this.state;
    if ((previous?.title ?? null) === title) return false;
    const next = { version: (previous?.version ?? 0) + 1, title, pending: true };
    this.storage.kv.put(key, next);
    this.state = next;
    return !previous?.pending;
  }

  track(text) {
    return this.listed && this.stage(documentTitle(text.toString()));
  }

  async flush() {
    const item = this.state;
    if (!item?.pending) return;
    await this.publish(item.version, item.title);
    if (this.state === item) {
      const saved = { ...item, pending: false };
      this.storage.kv.put(key, saved);
      this.state = saved;
    }
  }

  async respond(method, text) {
    const headers = { "Cache-Control": "private, no-store" };
    if (method !== "GET" && this.stage(method === "PUT" ? documentTitle(text.toString()) : null)) this.schedule();
    try {
      await this.flush();
      if (this.state?.pending) return Response.json({ error: "目录状态刚刚更新，请刷新" }, { status: 409, headers });
      return Response.json({ listed: this.listed }, { headers });
    } catch {
      return Response.json({ error: "目录同步暂时失败，请稍后刷新" }, { status: 503, headers });
    }
  }
}
