import { SignJWT, jwtVerify } from "jose";

const lifetime = 8 * 60 * 60;
const format = /^v1\.([0-9a-f]{32})\.([0-9a-f]{64})\.([0-9a-f]{64})$/;
const bytes = hex => Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));
const json = (data, status = 200, headers = {}) => Response.json(data, {
  status, headers: { "Cache-Control": "private, no-store", ...headers }
});

export const denied = () => json({ error: "请先输入编辑密码" }, 401);

function cookieName(url) {
  if (url.protocol === "https:") return "__Host-studio_editor";
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return "studio_editor_local";
  return null;
}

function cookie(url, token, age) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return cookieName(url) + "=" + token + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + age + secure;
}

export async function editorSession(request, env) {
  const url = new URL(request.url);
  const name = cookieName(url);
  const config = format.exec(env.EDITOR_AUTH || "");
  if (!config || !name) return null;
  const value = request.headers.get("Cookie")?.split(/;\s*/).find(part => part.startsWith(name + "="));
  if (!value) return null;
  try {
    const { payload } = await jwtVerify(value.slice(name.length + 1), bytes(config[3]), {
      algorithms: ["HS256"], audience: url.origin, requiredClaims: ["exp"]
    });
    return { expires: payload.exp * 1000, generation: config[1] };
  } catch { return null; }
}

export function connectionCanEdit(state, env, now = Date.now()) {
  const config = format.exec(env.EDITOR_AUTH || "");
  return Boolean(config && state?.expires > now && state.generation === config[1]);
}

async function readPassword(request) {
  if (Number(request.headers.get("Content-Length")) > 1024) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const data = new Uint8Array(1024);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > data.length) { await reader.cancel(); return null; }
    data.set(value, length);
    length += value.length;
  }
  return length ? data.subarray(0, length) : null;
}

export async function sessionEndpoint(request, env) {
  const url = new URL(request.url);
  if (request.method === "GET") {
    const session = await editorSession(request, env);
    return json({ expires: session?.expires ?? 0 });
  }
  if (!cookieName(url)) return json({ error: "请通过 HTTPS 解锁编辑" }, 403);
  if (request.headers.get("Origin") !== url.origin) return json({ error: "需要在本站操作" }, 403);
  if (request.method === "DELETE") return json({}, 200, { "Set-Cookie": cookie(url, "", 0) });
  if (request.method !== "POST") return json({ error: "无效的操作" }, 405);
  const config = format.exec(env.EDITOR_AUTH || "");
  if (!config) return json({ error: "站点尚未配置编辑密码" }, 503);
  const { success } = await env.LOGIN_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") || "local" });
  if (!success) return json({ error: "尝试过于频繁，请一分钟后再试" }, 429, { "Retry-After": "60" });
  if (request.headers.get("Content-Type")?.split(";")[0] !== "text/plain") return json({ error: "请求格式错误" }, 415);
  const password = await readPassword(request);
  if (!password) return json({ error: "请输入有效的密码" }, 400);
  const material = await crypto.subtle.importKey("raw", password, "PBKDF2", false, ["deriveBits"]);
  const derived = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: bytes(config[1]), iterations: 100000 }, material, 256);
  if (!crypto.subtle.timingSafeEqual(derived, bytes(config[2]))) return json({ error: "编辑密码不正确" }, 401);
  const expiry = Math.floor(Date.now() / 1000) + lifetime;
  const token = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setAudience(url.origin)
    .setIssuedAt().setExpirationTime(expiry).sign(bytes(config[3]));
  return json({ expires: expiry * 1000 }, 200, { "Set-Cookie": cookie(url, token, lifetime) });
}
