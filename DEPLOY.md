# 扫码版维护说明

前端发布在 [GitHub Pages](https://gnchuhuda.github.io/netease-expandplaylist/)，后端为独立的 `shiyin-playlist` Worker。浏览器只向构建时固定的 Worker 地址发起接口请求。两个服务分别更新，普通用户无需安装这些工具。

## 测试与构建

使用 Node.js 22.19 或更新版本。仓库锁定了 Wrangler 的版本。

```sh
npm ci
npm test
npm run build:worker
npm run build:pages
```

- `web/` 是扫码版源码，`web/endpoint.mjs` 仅包含公开地址。请用构建结果发布，源模板的网络策略默认禁止连接。
- `docs/` 用于本机版和离线版。构建时只复制白名单内的静态文件到 `dist/pages/` 和 `dist/pages/offline/`。
- 两个页面的「使用帮助」都在构建时从 `USER_GUIDE.md` 生成。修改章节名或顺序后，在 `scripts/guide.mjs` 同步目录，再运行测试与构建。下载按钮使用本站的 `shiyin-guide.pdf`，图解更新时同步替换 `guide/shiyin-guide.pdf`。
- `worker/` 是服务端源码。不要将 Worker 的构建目录、配置文件、运行日志或调试记录发布到 Pages。
- GitHub Pages 选择从 `gh-pages` 分支根目录发布，保留 `.nojekyll`。只把 `dist/pages/` 内的文件提交到此分支。

## 更新后端

```sh
npx wrangler login --scopes account:read user:read workers_scripts:write
npm run deploy:worker
```

首次部署时，确认 Worker 名称与账号无冲突。为新的 Worker 单独生成 32 个随机字节，用 64 位十六进制表示，直接传入 Cloudflare Secret。下列命令会令旧会话失效，仅在首次配置或有意轮换密钥时执行。

```sh
node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))" | npx wrangler secret put SESSION_KEY
```

在另一个账号部署时，将 `web/endpoint.mjs` 中的地址改为自己刚部署的 Worker HTTPS 来源，不带路径或结尾斜杠。在 `worker/online.mjs` 中设置对应 Pages 来源，更新来源隔离测试，再构建发布两端。不要在 URL、前端配置、Git、截图或工单中包含秘密。

## 发布检查

- 从 Pages 打开首页，确认二维码能显示并维持等待扫码状态。其他来源不应获得跨域许可。未登录的歌单读写必须返回 401。
- 取码超时或连接中断时，浏览器用全新的随机标签页标识请求 `POST /api/session`，不发送当前登录会话，不调用网易云，也不使用第三方检测服务。连通仅代表这次请求成功。若同一电脑换网络后结果不同，优先排查到 Worker 域名的连通性。只收集提示文字，避免索要请求记录。
- 用测试账号验证「全部扩展」及「自选歌曲」。自选模式确认前核对勾选数量，确认后检查新歌单和原歌单。
- 先发布兼容旧前端的 Worker，再发布新增「智能推荐」的网页。确认未登录的推荐接口均拒绝访问。检查「换一批」的勾选保留，以及只选推荐和保留原曲两种预览。评估只读取元数据，结果不落库。不要把真实歌单或测试快照提交到版本库。
- 退出后检查当前页是否清空会话和曲目。服务端不持久化账号数据。加密会话及匹配的标签页标识在有效期内仍需保密。退出页面不能撤销网易云已经授权的设备。
- 保持 Worker 日志采集关闭。请勿将用户二维码、请求头、请求体或网易云响应写入日志。
- 账号过滤只通过已登录会话申请，网页默认不读取。用模拟数据检查未勾选时没有 `exclusions` 请求，听歌两项共用查询，读取失败时选项保持关闭，切换歌单后记录清空。不要保存用户的排除编号或播放响应。
