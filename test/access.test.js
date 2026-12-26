import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { SignJWT } from "jose";
import { connectionCanEdit, editorSession, sessionEndpoint } from "../server/access.js";

const origin = "https://dev.alan233.cc";
function config() {
  const salt = randomBytes(16).toString("hex");
  const key = randomBytes(32);
  const env = { EDITOR_AUTH: ["v1", salt, randomBytes(32).toString("hex"), key.toString("hex")].join(".") };
  return { salt, key, env };
}

test("公开会话状态只返回有效期；密码轮换和到期同时适用于已连接的编辑器", async () => {
  const a = config(), b = config();
  const exp = Math.floor(Date.now() / 1000) + 60;
  const token = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setAudience(origin).setExpirationTime(exp).sign(a.key);
  const request = new Request(origin + "/api/session", { headers: { Cookie: "__Host-studio_editor=" + token } });
  const state = await editorSession(request, a.env);
  assert.deepEqual(state, { expires: exp * 1000, generation: a.salt });
  assert.deepEqual(await (await sessionEndpoint(request, a.env)).json(), { expires: exp * 1000 });
  assert.equal(connectionCanEdit(state, a.env), true);
  assert.equal(connectionCanEdit(state, a.env, exp * 1000), false);
  assert.equal(connectionCanEdit(state, b.env), false);
  assert.equal(connectionCanEdit(null, a.env), false);
  assert.equal(await editorSession(request, b.env), null);
});

test("未设置密码时保持只读；线上退出时清除限本站使用的 HttpOnly Cookie", async () => {
  const url = origin + "/api/session";
  assert.deepEqual(await (await sessionEndpoint(new Request(url), {})).json(), { expires: 0 });
  const headers = { Origin: origin };
  const response = await sessionEndpoint(new Request(url, { method: "POST", headers }), {});
  assert.equal(response.status, 503);
  const end = await sessionEndpoint(new Request(url, { method: "DELETE", headers }), {});
  const cookie = end.headers.get("Set-Cookie");
  for (const attr of ["__Host-studio_editor=", "HttpOnly", "SameSite=Strict", "Secure", "Max-Age=0", "Path=/"]) assert.ok(cookie.includes(attr));
});
