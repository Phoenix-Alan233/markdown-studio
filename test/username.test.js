import assert from "node:assert/strict";
import test from "node:test";
import { normalizeUsername } from "../shared/username.js";

test("用户名保留完整 emoji 和姓名内的空格，长度与输入框 maxlength 一致", () => {
  assert.equal(normalizeUsername("  小周 Alan 👩‍💻  "), "小周 Alan 👩‍💻");
  assert.equal(normalizeUsername("😀".repeat(12)), "😀".repeat(12));
  for (const invalid of [null, 1, "", "　 ", "\u200b", "\t甲", "A\nB", "A\u0085", "\u202e甲", "A\ud800", "\udfffB", "😀".repeat(12) + "A"]) {
    assert.equal(normalizeUsername(invalid), "");
  }
});
