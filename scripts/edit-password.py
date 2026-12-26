"""Create the Worker secret for a shared editing password."""

import argparse
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def configure_local(value):
    path = ROOT / ".dev.vars"
    original = path.read_text() if path.exists() else ""
    other_lines = [line for line in original.splitlines() if not re.match(r"^\s*(?:export\s+)?EDITOR_AUTH\s*=", line)]
    with tempfile.NamedTemporaryFile(mode="w", dir=ROOT, prefix=".dev.vars.", delete=False) as tmp:
        tmp.write("\n".join([*other_lines, "EDITOR_AUTH=" + value]) + "\n")
    os.replace(tmp.name, path)
    os.utime(ROOT / "wrangler.jsonc", None)  # 通知正在运行的 Wrangler 重新读取 .dev.vars。
    print("本地编辑密码已设置。可在本地预览中解锁编辑。")


def configure_cloud(value):
    # Wrangler 需要使用终端完成浏览器登录或选择账号，因此从私有临时文件读取密钥。
    with tempfile.TemporaryDirectory() as directory:
        with tempfile.NamedTemporaryFile(mode="w", dir=directory, suffix=".json", delete=False) as payload:
            json.dump({"EDITOR_AUTH": value}, payload)
        result = subprocess.run(["npx", "--no-install", "wrangler", "secret", "bulk", payload.name], cwd=ROOT)
    if result.returncode:
        sys.exit(result.returncode)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=("local", "cloud"))
    target = parser.parse_args().target
    if not sys.stdin.isatty():
        sys.exit("请在交互式终端中运行，以便隐藏输入。")
    password = getpass.getpass("设置编辑密码（输入时隐藏）：")
    if not password or len(password.encode()) > 1024:
        sys.exit("请输入 1 到 1024 字节的密码。")
    if password != getpass.getpass("再次输入："):
        sys.exit("两次输入不同，请重新运行。")
    salt = secrets.token_bytes(16)
    verifier = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 100000)
    value = ".".join(("v1", salt.hex(), verifier.hex(), secrets.token_hex(32)))
    if target == "local":
        configure_local(value)
    else:
        configure_cloud(value)


if __name__ == "__main__":
    main()
