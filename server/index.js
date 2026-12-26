import { routePartykitRequest } from "partyserver";
import { YServer } from "y-partyserver";
import { loadStorage } from "./storage.js";
import { History, alias } from "./history.js";
import { guide } from "./guide.js";
import { connectionCanEdit, denied, editorSession, sessionEndpoint } from "./access.js";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const roomPath = new RegExp("^/parties/pad/(" + uuid + ")$");
const infoPath = new RegExp("^/api/documents/(" + uuid + ")(/preview|/history(?:/(?:git|restore|[1-9]\\d*))?)?$");

export class Pad extends YServer {
  static options = { hibernate: true };

  async onLoad() {
    const storage = this.ctx.storage;
    const current = loadStorage(this.document, storage.sql);
    this.exists = current.exists;
    this.history = new History(this.document, storage, this.exists);
    this.document.on("update", (update, origin, doc, txn) => {
      try {
        storage.transactionSync(() => {
          current.save(update);
          this.history.record(txn);
        });
      } catch (error) {
        // Yjs 已在内存中应用了修改，只有重新加载才能回到 SQLite 中最后成功写入的状态。
        console.error("文档保存失败", error);
        this.ctx.abort("Document persistence failed");
      }
    });
    this.document.awareness.on("update", ({ added, updated }, conn) => {
      if (!conn?.setState) return;
      for (const id of [...added, ...updated]) {
        const name = this.document.awareness.getStates().get(id)?.user?.name;
        if (name && conn.state?.author !== alias(name)) conn.setState(state => ({ ...state, author: alias(name) }));
      }
    });
  }

  async onRequest(request) {
    const historyPath = new URL(request.url).pathname.split("/").slice(4);
    if (historyPath[0] === "preview") {
      if (!this.exists) return new Response(null, { status: 404 });
      return Response.json({ source: this.document.getText("markdown").toString() }, {
        headers: { "Cache-Control": "no-store" }
      });
    }
    if (historyPath[0] === "history") {
      if (!this.exists) return new Response(null, { status: 404 });
      return this.history.respond(request, historyPath[1] || "");
    }
    if (request.method === "POST" && !this.exists) {
      const initial = await request.text();
      let author;
      try { author = decodeURIComponent(request.headers.get("X-Pad-Author") || ""); } catch { author = ""; }
      this.document.transact(() => {
        this.document.getMap("meta").set("created", true);
        this.document.getText("markdown").insert(0, initial);
      }, { historyAction: { author: alias(author), title: "创建文档" } });
      this.exists = true;
    }
    return new Response(null, { status: this.exists ? 204 : 404 });
  }

  onConnect(connection, context) {
    if (!this.exists) return connection.close(1008, "Document not found");
    const headers = context.request.headers;
    const state = { expires: Number(headers.get("X-Studio-Expires")), generation: headers.get("X-Studio-Generation") };
    if (!connectionCanEdit(state, this.env)) return connection.close(1008, "Unlock editing");
    connection.setState(state);
    return super.onConnect(connection, context);
  }

  onMessage(connection, message) {
    if (!connectionCanEdit(connection.state, this.env)) return connection.close(1008, "Unlock editing");
    return super.onMessage(connection, message);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return new Response(null, { status: 403 });
    if (url.pathname === "/api/session") return sessionEndpoint(request, env);

    const info = infoPath.exec(url.pathname);
    const upgrade = request.headers.has("Upgrade");
    if (!upgrade && request.method === "GET" && info?.[2] === "/preview") {
      return routePartykitRequest(new Request(new URL("/parties/pad/" + info[1] + "/preview", url)), env);
    }
    if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/parties/")) return env.ASSETS.fetch(request);
    const session = await editorSession(request, env);
    if (!session) return denied();

    if (url.pathname === "/api/documents" && request.method === "POST") {
      const id = crypto.randomUUID();
      const endpoint = new URL("/parties/pad/" + id, url);
      const template = url.searchParams.get("template");
      let initial = template === "guide" ? guide : "# 未命名文档\n\n";
      if (template === "import") {
        if (!request.headers.get("Content-Type")?.startsWith("text/markdown")) return new Response(null, { status: 415 });
        const reader = request.body?.getReader();
        const decoder = new TextDecoder();
        let size = 0;
        initial = "";
        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1024 * 1024) {
            await reader.cancel();
            return new Response("Markdown files must be 1 MiB or smaller", { status: 413 });
          }
          initial += decoder.decode(value, { stream: true });
        }
        initial += decoder.decode();
      }
      const headers = { "X-Pad-Author": request.headers.get("X-Pad-Author") || "" };
      const result = await routePartykitRequest(new Request(endpoint, { method: "POST", headers, body: initial }), env);
      if (result?.status !== 204) return new Response("Creation failed", { status: 503 });
      return Response.json({ id }, { status: 201, headers: { "Cache-Control": "no-store" } });
    }

    if (info && info[2] !== "/preview" && !upgrade && (request.method === "GET" || (info[2] && request.method === "POST"))) {
      url.pathname = "/parties/pad/" + info[1] + (info[2] || "");
      return routePartykitRequest(new Request(url, { method: request.method, body: request.body }), env);
    }
    if (roomPath.test(url.pathname) && request.method === "GET" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const internal = new Request(request);
      internal.headers.set("X-Studio-Expires", String(session.expires));
      internal.headers.set("X-Studio-Generation", session.generation);
      return routePartykitRequest(internal, env);
    }
    return new Response(null, { status: 404 });
  }
};
