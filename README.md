# 合写

合写是一个可以部署在 Cloudflare Workers 上的协作 Markdown 编辑器。文档链接提供公开预览。协作者用共享密码解锁后，可以同时修改正文、看到彼此的光标，并实时预览标题、列表、表格、代码块和 KaTeX 数学公式。桌面默认双栏，手机可以在编辑和预览之间切换。

## 本地运行

使用 Node.js 22.19 或更高版本。设置密码的脚本使用 Python 3 标准库。在项目根目录运行以下命令。

```sh
npm ci
npm run password:local
npm run dev
```

打开 <http://127.0.0.1:8787/>。点击右上角的“解锁编辑”，输入刚才在终端设置的密码，首次解锁会创建一份“协作手记”。点击“分享文档”，把链接粘贴到这台电脑上的无痕窗口，就能看到访客预览。要模拟第二位协作者，可以在无痕窗口也解锁编辑。侧栏底部可以修改署名。修改前端源文件后，重新运行 `npm run build` 并刷新页面即可预览。

## 文档与访问权限

- 每份文档都有独立的 `/d/<UUID>` 链接。当前采用链接分享，任何拿到链接的人都可以阅读当前正文。访客刷新页面即可读取最新内容。公网部署后，把域名下的文档链接发给同伴即可协作。侧栏的“最近打开”只显示当前浏览器的记录。
- 全站共用一个编辑密码。解锁后的浏览器可以新建、导入文档，还可以协作、查看历史、恢复版本和导出 Git 历史。桌面侧栏或手机文档菜单中的“退出编辑”会清除本浏览器的编辑 Cookie。
- 编辑会话有效期为 8 小时。服务端使用加盐的 PBKDF2 校验密码，并为编辑者签发 HttpOnly Cookie，线上通过 HTTPS 发送。每个 Cloudflare 节点对同一来源 IP 的登录请求限流，每分钟 5 次。
- 本地密码配置写入 Git 忽略的 `.dev.vars`。要更换密码，重新运行相应环境的设置命令；正在运行的本地预览会重新加载配置，线上等待新的 Worker 版本生效。更换时会轮换签名密钥，旧会话需要重新解锁。尚未设置密码时，已有文档仍可预览。
- Worker 为每份文档分配一个 Durable Object。编辑通过 WebSocket 同步，并保存在该对象的 SQLite 数据库中。已经打开的页面断线后还可以继续编辑，恢复连接时 Yjs 会合并双方的修改。
- 本地服务的数据存放在 `.wrangler/state/`。Git 仓库保存应用源码。本地草稿要带到线上，可以在本地导出 `.md`，然后在生产站点导入。每次导入会创建一份新文档，单个文件上限为 1 MiB。
- 预览使用 Markdown-it 和 KaTeX。要发布到 MkDocs 博客，可以把导出的文件放回博客仓库，再用博客原有的构建流程发布。MkDocs 插件、主题和本地附件由博客工程处理。

## 版本历史

打开文档右上角的 **历史**。左侧按时间列出版本、协作署名和说明。选择一个版本后可以查看完整 Markdown，也可以选择比较基准，用逐行差异查看新增和删除的内容。

- 同一署名连续编辑的内容按最长一分钟归入一个版本。切换编辑者或打开历史时，服务端会结束当前这组改动。离线编辑在重连同步后计入历史，时间和署名以服务端收到内容时为准。署名由协作者自行填写。
- 填写说明并点击 **保存版本**，可以留下“初稿”“送审稿”等命名记录。选择旧版本并确认 **恢复此版本** 后，正文会同步给在线协作者，恢复操作会追加一条记录。如果期间有人编辑，先刷新历史查看新内容，再决定是否恢复。
- 已有文档升级后的第一条记录是“启用历史时的正文”。升级前的逐次改动无法追溯。只有解锁编辑后才能查看、导出和恢复历史。历史可能包括从当前正文中删去的内容。

**导出 Git 历史** 会下载 `document.gitstream`。每个文档版本都对应一条 Git 提交，文件名为 `document.md`。在下载目录中运行以下命令，会生成一个独立仓库。

```sh
git init -b main document-history
git -C document-history fast-import < document.gitstream
git -C document-history restore --source=HEAD --staged --worktree -- document.md
git -C document-history log --oneline
```

版本平时保存在文档所在的 Durable Object 中，导出后可以自行把这个 Git 仓库推送到 GitHub。

## 通过 GitHub 部署到 dev.alan233.cc

1. 把这个目录作为独立仓库推送到你的 GitHub 账号。项目根目录应直接包含 `package.json`、`package-lock.json` 和 `wrangler.jsonc`。
2. 在管理 `alan233.cc` 的 Cloudflare 账号中打开 **Workers & Pages**，创建 Worker，选择连接 GitHub，再选择这个仓库。私有仓库需要授予 Cloudflare GitHub App 对该仓库的访问权限。
3. 在构建设置中填写下表的值。Cloudflare 会根据锁文件安装依赖。

| 设置项 | 值 |
| --- | --- |
| Worker 名称 | `alan233-markdown-studio` |
| 生产分支 | `main` |
| 根目录 | 仓库根目录 |
| 构建命令 | `npm run build` |
| 部署命令 | `npx wrangler deploy` |
| 构建环境变量 | `NODE_VERSION=22.19.0` |

4. 运行首次部署。Wrangler 根据 `wrangler.jsonc` 创建 SQLite Durable Object 类 `Pad`，绑定静态资源，并把自定义域名 `dev.alan233.cc` 绑定到这个 Worker。域名应当处于同一账号的活动区域中，且该子域名可用于新 Worker。
5. 首次部署成功后，在本地项目目录执行以下命令。登录管理该 Worker 的 Cloudflare 账号，在终端中输入你想用于线上的共享密码。脚本生成密码校验值和独立的会话签名密钥，再通过 Wrangler 写入 Worker 运行时 Secret `EDITOR_AUTH`。本地和线上可以设置不同的密码。

```sh
npx wrangler login
npm run password:cloud
```

6. 域名证书生效后，打开 <https://dev.alan233.cc>，解锁并创建文档。用无痕窗口打开同一链接可以验证访客预览。开启自动构建后，推送到生产分支会触发下一次部署。
