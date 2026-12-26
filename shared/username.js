export const usernameError = "请输入有效的用户名，长度为 1 到 24 个字符";

export function normalizeUsername(value) {
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value)) return "";
  const name = value.trim();
  // maxlength 按 UTF-16 单元计数；保留 emoji 内的连接符，但不能只用不可见字符署名。
  if (name.length > 24 || !/[^\s\p{Default_Ignorable_Code_Point}]/u.test(name)) return "";
  return name;
}
