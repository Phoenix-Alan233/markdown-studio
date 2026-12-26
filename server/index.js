import { routePartykitRequest } from "partyserver";
import { YServer } from "y-partyserver";
import { loadStorage } from "./storage.js";
import { History } from "./history.js";
import { guide } from "./guide.js";
import { connectionCanEdit, denied, editorSession, sessionEndpoint } from "./access.js";
import { directoryOf, listDocuments } from "./directory.js";
import { DocumentListing } from "./listing.js";
import { documentTitle } from "../shared/document-title.js";
import { normalizeUsername, usernameError } from "../shared/username.js";
export { SharedDirectory } from "./directory.js";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const roomPath = new RegExp("^/parties/pad/(" + uuid + ")$");
const infoPath = new RegExp("^/api/documents/(" + uuid + ")(/preview|/listing|/history(?:/(?:git|restore|[1-9]\\d*))?)?$");

function headerUsername(request) {
  try { return normalizeUsername(decodeURIComponent(request.headers.get("X-Pad-Author") || "")); }
  catch { return ""; }
}

const usernameRequired = () => Response.json({ error: usernameError }, { status: 400, headers: { "Cache-Control": "no-store" } });

export class Pad extends YServer {
  static options = { hibernate: true };

  async onLoad() {
    const storage = this.ctx.storage;
    const current = loadStorage(this.document, storage.sql);
    this.exists = current.exists;
    this.history = new History(this.document, storage, this.exists);
    const schedule = () => this.ctx.waitUntil(storage.setAlarm(Date.now() + 750));
    this.listing = new DocumentListing(storage, (version, title) => directoryOf(this.env).updateListing(this.name, version, title), schedule);
    if (this.listing.state?.pending && await storage.getAlarm() === null) schedule();
    this.document.on("update", (update, origin, doc, txn) => {
      try {
        const needsAlarm = storage.transactionSync(() => {
          current.save(update);
          this.history.record(txn);
          if (origin?.shareOnCreate) return this.listing.stage(documentTitle(this.history.text.toString()));
          return txn.changed.has(this.history.text) && this.listing.track(this.history.text);
        });
        if (needsAlarm) schedule();
      } catch (error) {
        // Yjs 已在内存中应用了修改，只有重新加载才能回到 SQLite 中最后成功写入的状态。
        console.error("文档保存失败", error);
        this.ctx.abort("Document persistence failed");
      }
    });
    this.document.awareness.on("update", ({ added, updated }, conn) => {
      if (!conn?.setState) return;
      for (const id of [...added, ...updated]) {
        const author = normalizeUsername(this.document.awareness.getStates().get(id)?.user?.name);
        if (author && conn.state?.author !== author) conn.setState(state => ({ ...state, author }));
      }
    });
  }

  async onRequest(request) {
    const historyPath = new URL(request.url).pathname.split("/").slice(4);
    if (historyPath[0] === "listing") {
      if (!this.exists) return Response.json({ error: "文档不存在" }, { status: 404 });
      return this.listing.respond(request.method, this.history.text);
    }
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
      const author = headerUsername(request);
      if (!author) return usernameRequired();
      const initial = await request.text();
      const shareOnCreate = request.headers.get("X-Studio-Share-On-Create") === "1";
      this.document.transact(() => {
        this.document.getMap("meta").set("created", true);
        this.document.getText("markdown").insert(0, initial);
      }, { historyAction: { author, title: "创建文档" }, shareOnCreate });
      this.exists = true;
      if (shareOnCreate) {
        try { await this.listing.flush(); }
        catch { return new Response(null, { status: 202 }); }  // 文档已创建，目录变更会由 alarm 重试。
      }
    }
    return new Response(null, { status: this.exists ? 204 : 404 });
  }

  onConnect(connection, context) {
    if (!this.exists) return connection.close(1008, "Document not found");
    const headers = context.request.headers;
    const author = normalizeUsername(new URL(context.request.url).searchParams.get("username"));
    if (!author) return connection.close(1008, "Username required");
    const state = { expires: Number(headers.get("X-Studio-Expires")), generation: headers.get("X-Studio-Generation"), author };
    if (!connectionCanEdit(state, this.env)) return connection.close(1008, "Unlock editing");
    connection.setState(state);
    return super.onConnect(connection, context);
  }

  onMessage(connection, message) {
    if (!connectionCanEdit(connection.state, this.env)) return connection.close(1008, "Unlock editing");
    if (!normalizeUsername(connection.state.author)) return connection.close(1008, "Username required");
    return super.onMessage(connection, message);
  }

  async onAlarm() {
    try {
      await this.listing.flush();
    } catch {
      await this.ctx.storage.setAlarm(Date.now() + 30_000);
      return;
    }
    if (this.listing.state?.pending) await this.ctx.storage.setAlarm(Date.now() + 750);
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
    if (!upgrade && request.method === "GET" && url.pathname === "/api/directory") return listDocuments(url, env);
    if (!upgrade && request.method === "GET" && info?.[2] === "/preview") {
      return routePartykitRequest(new Request(new URL("/parties/pad/" + info[1] + "/preview", url)), env);
    }
    if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/parties/")) return env.ASSETS.fetch(request);
    const session = await editorSession(request, env);
    if (!session) return denied();

    if (url.pathname === "/api/documents" && request.method === "POST") {
      const author = headerUsername(request);
      if (!author) return usernameRequired();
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
      const headers = { "X-Pad-Author": encodeURIComponent(author) };
      if (template === "shared") headers["X-Studio-Share-On-Create"] = "1";
      const result = await routePartykitRequest(new Request(endpoint, { method: "POST", headers, body: initial }), env);
      if (result?.status !== 204 && result?.status !== 202) return new Response("Creation failed", { status: 503 });
      return Response.json({ id }, { status: 201, headers: { "Cache-Control": "no-store" } });
    }

    if (info?.[2] === "/listing" && !upgrade) {
      if (!["GET", "PUT", "DELETE"].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: "GET, PUT, DELETE" } });
      return routePartykitRequest(new Request(new URL("/parties/pad/" + info[1] + "/listing", url), { method: request.method }), env);
    }
    if (info && info[2] !== "/preview" && !upgrade && (request.method === "GET" || (info[2] && request.method === "POST"))) {
      url.pathname = "/parties/pad/" + info[1] + (info[2] || "");
      return routePartykitRequest(new Request(url, { method: request.method, body: request.body }), env);
    }
    if (roomPath.test(url.pathname) && request.method === "GET" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      if (!normalizeUsername(url.searchParams.get("username"))) return usernameRequired();
      const internal = new Request(request);
      internal.headers.set("X-Studio-Expires", String(session.expires));
      internal.headers.set("X-Studio-Generation", session.generation);
      return routePartykitRequest(internal, env);
    }
    return new Response(null, { status: 404 });
  }
};
