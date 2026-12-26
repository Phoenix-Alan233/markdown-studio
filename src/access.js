const $ = id => document.getElementById(id);

export async function getExpiry() {
  const response = await fetch("/api/session", { cache: "no-store" });
  if (!response.ok) throw Error("无法检查编辑会话");
  return (await response.json()).expires;
}

export function bindAccess(onLock) {
  $("unlock").onclick = () => {
    $("login-error").textContent = "";
    $("password").value = "";
    $("login-dialog").showModal();
    $("password").focus();
  };
  $("login-cancel").onclick = () => $("login-dialog").close();
  $("login-dialog").addEventListener("close", () => { $("password").value = ""; });
  $("login-form").onsubmit = async event => {
    event.preventDefault();
    const submit = $("login-submit");
    submit.disabled = true;
    try {
      const response = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "text/plain" }, body: $("password").value });
      if (!response.ok) throw Error((await response.json()).error);
      location.reload();
    } catch (error) {
      $("login-error").textContent = error instanceof TypeError ? "无法连接，请检查网络后重试。" : error.message;
      $("password").select();
    } finally { submit.disabled = false; }
  };
  $("lock").onclick = async () => {
    try {
      const response = await fetch("/api/session", { method: "DELETE" });
      if (!response.ok) throw Error();
      localStorage.setItem("pad:locked", crypto.randomUUID());
      onLock();
    } catch { $("status").textContent = "退出编辑失败，请联网后重试"; }
  };
  window.addEventListener("storage", event => { if (event.key === "pad:locked") onLock(); });
}
