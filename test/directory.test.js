import assert from "node:assert/strict";
import test from "node:test";
import { DocumentListing } from "../server/listing.js";
import { documentTitle } from "../shared/document-title.js";

function memoryStorage() {
  const data = new Map();
  return { kv: {
    get: key => structuredClone(data.get(key)),
    put: (key, value) => data.set(key, structuredClone(value))
  } };
}

test("普通文档的编辑和重复移出不会向共享目录发送数据", async () => {
  const listing = new DocumentListing(memoryStorage(), assert.fail, assert.fail);
  const untouched = { toString: () => assert.fail("unlisted text should not be read") };
  assert.equal(listing.track(untouched), false);
  for (const method of ["GET", "DELETE"]) {
    const result = await listing.respond(method, untouched);
    assert.deepEqual(await result.json(), { listed: false });
  }
});

test("加入时目录暂时不可达，文档重启后可以按同一个版本重试", async () => {
  const storage = memoryStorage();
  let alarms = 0;
  const failing = new DocumentListing(storage, async () => { throw Error("unavailable"); }, () => alarms++);
  assert.equal((await failing.respond("PUT", "# 修订手记\n\n草稿")).status, 503);
  assert.equal(alarms, 1);
  const sent = [];
  const resumed = new DocumentListing(storage, async (...args) => sent.push(args), () => alarms++);
  assert.deepEqual(await (await resumed.respond("GET")).json(), { listed: true });
  await resumed.respond("PUT", "# 修订手记\n\n新正文");
  assert.deepEqual(sent, [[1, "修订手记"]]);
  assert.equal(alarms, 1);
});

test("旧的重命名确认不能清除后来移出目录的待同步记录", async () => {
  let finishRename;
  const sent = [];
  const listing = new DocumentListing(memoryStorage(), async (version, title) => {
    sent.push([version, title]);
    if (version === 2) await new Promise(resolve => { finishRename = resolve; });
  }, () => {});
  await listing.respond("PUT", "# 初稿");
  assert.equal(listing.track("# 定稿"), true);
  const rename = listing.flush();
  listing.stage(null);
  finishRename();
  await rename;
  assert.equal(listing.state.pending, true);
  await listing.flush();
  assert.deepEqual(sent, [[1, "初稿"], [2, "定稿"], [3, null]]);
  assert.equal(listing.listed, false);
  assert.equal(listing.track("# 私有标题"), false);
});

test("共享目录与编辑器使用同一标题，完整保留标题边界上的 Unicode 字符", () => {
  assert.equal(documentTitle("第一段\n\n# 标题\n\n正文"), "标题");
  assert.equal(documentTitle("只有正文"), "未命名文档");
  assert.equal(documentTitle("# " + "天".repeat(79) + "🚀文"), "天".repeat(79) + "🚀");
});
