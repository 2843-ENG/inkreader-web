# InkReader Web

InkReader 的独立 Web 服务版（与 Android 工程 [inkreader](https://github.com/2843-ENG/inkreader) 完全分离，互不依赖）。

## 技术栈与结构

- `apps/server`：NestJS 10 + Prisma(PostgreSQL) + AWS SDK(S3 兼容存储)，单用户 Cookie 会话认证。
- `apps/web`：React 18 + Vite + TypeScript，阅读页复用原项目的阅读引擎（`public/reader/` 内已内置 `reader.js`、`reader.css`、`epub.min.js`、`jszip.min.js`，**无需安卓仓库源码即可构建运行**）。
- `deploy`：免 Docker 部署脚本（一键初始化 `setup.sh` + PM2 配置 `ecosystem.config.cjs`）。

生产模式下 NestJS 直接托管 `apps/web/dist` 静态文件，线上只需运行一个 Node.js 进程。

## 已实现功能（第一期）

- 单用户密码登录（HttpOnly HMAC Cookie 会话）
- 书架与分组管理（增删改查分组、移动书籍、搜索、最近阅读、拖拽/多选上传）
- EPUB 上传解析（OPF 元数据、封面提取）与 TXT 解析（UTF-8 / UTF-16 / GB18030 编码识别、章节识别、6000 字切块），自动生成 SVG 文字封面
- 原文件与封面存 S3，后端同源流式转发（保留 `.epub` 后缀满足 epub.js 判定）
- 阅读器：触屏滑动 / 鼠标三区点击 / 键盘翻页、目录跳转、书签增删跳转、进度条拖拽、字号/行距/字体/页边距/5 套纸张主题/亮度调节、阅读进度云端记忆与续读
- **TTS 语音朗读（纯浏览器端合成，不走后端中转）**：
  - 支持系统内置语音（Web Speech API `speechSynthesis`，免费无需 Key）和 10 种云端/自定义引擎（OpenAI Speech、Gemini TTS、Fish Audio、Azure 语音、阿里云百炼、火山引擎、AWS Polly、MiMo、Breeze TTS、Legado 自定义 HTTP 规则 `{{speakText}}` / `{{speakSpeed}}`）。
  - 浏览器直接请求厂商接口并用 `<audio>` / `speechSynthesis` 播放；API Key 只保存在你的 TTS 配置里并直接发给厂商，不经过本服务后端。
  - 后端仅复用 `settings` 表提供 `GET/PUT /api/settings/tts` 保存引擎参数与朗读偏好（不在服务端合成音频）。
  - 预合成缓冲池（3~10 段可调）、浏览器内存 LRU 音频缓存、超长自然段按标点二次切分、跨章连续朗读。
  - 朗读段落红字高亮、自动翻页跟随；手动翻页进入“自由浏览”不干扰朗读，可一键“回到朗读”；悬浮控制条支持上一段/下一段/暂停/停止。
  - 引擎管理弹窗支持增删改、获取远端音色列表和“保存并试听”（方便直接验证 API Key 与跨域连通性）。

> **关于浏览器跨域（CORS）**：音频直连厂商接口时受浏览器同源策略约束。OpenAI、Gemini 等常见接口支持浏览器 CORS；部分服务（如 AWS Polly、或你自己搭建但未配 `Access-Control-Allow-Origin` 的 HTTP 接口）会拦截浏览器跨域请求，界面会给出明确提示，请换用支持 CORS 的接口或使用系统内置语音。

## 本地开发

```bash
npm install

# 准备配置：复制 apps/server/.env.example 为 apps/server/.env，填入真实 DATABASE_URL、S3、APP_PASSWORD、SECRET_KEY
cp apps/server/.env.example apps/server/.env
# Windows PowerShell 用: Copy-Item apps/server/.env.example apps/server/.env

# 初始化数据库表（Prisma migrate）
cd apps/server && npx prisma migrate deploy && cd ../..

# 开发模式（后端 3000，前端 Vite 开发服务器代理 /api）
npm run dev:server
npm run dev:web

# 生产构建 + 运行
npm run build
npm start
```

## 云服务器部署（免 Docker，适配沙盒环境）

要求：Node.js >= 20（推荐 20 或 22），可访问你的 PostgreSQL 和 S3。

```bash
git clone <你的 inkreader-web 仓库地址>
cd inkreader-web

# 1. 创建并编辑环境配置
cp apps/server/.env.example apps/server/.env
vim apps/server/.env   # 修改 DATABASE_URL / S3_* / APP_PASSWORD / SECRET_KEY / PORT

# 2. 一键安装依赖、执行 prisma migrate deploy、构建前后端
bash deploy/setup.sh

# 3. 启动（二选一）
npm start                                          # 前台运行
npm install -g pm2 && pm2 start deploy/ecosystem.config.cjs && pm2 save   # PM2 后台守护
```

### 环境变量说明（`apps/server/.env`）

| 变量 | 说明 |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 连接串（如 `postgresql://...?sslmode=require`） |
| `S3_ENDPOINT` / `S3_REGION` | S3 兼容端点与区域（自建 MinIO / R2 / 兼容网关填对应地址） |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | S3 密钥（仅服务端使用，不下发浏览器） |
| `S3_BUCKET` | 已存在的桶名（程序不自动建桶，请提前创建） |
| `S3_FORCE_PATH_STYLE` | 非 AWS 原生 S3 一般保持 `"true"` |
| `S3_PREFIX` | 对象 key 前缀，默认 `inkreader`（多项目共用桶时隔离用） |
| `PORT` | 监听端口，默认 `3000` |
| `APP_PASSWORD` | Web 端登录密码，务必修改 |
| `SECRET_KEY` | 登录 Cookie 签名密钥，务必改为随机长字符串 |
| `WEB_DIST_PATH` | 可选：自定义前端构建产物目录（默认自动定位 `apps/web/dist`） |

### 反向代理（可选）

如果前面挂 Nginx / Caddy，将域名反代到 `http://127.0.0.1:<PORT>` 即可（上传接口走 multipart，Nginx 建议设 `client_max_body_size 200m;` 避免大电子书上传被 413 拦截）。

## 数据说明

- 数据库表通过 `apps/server/prisma/migrations` 管理（表名：`book_groups`、`books`、`progress`、`bookmarks`、`settings`）。若与其他应用共用一个数据库，建议在 `DATABASE_URL` 中用 `?schema=inkreader` 指定独立 schema 隔离（需先执行 `CREATE SCHEMA IF NOT EXISTS inkreader;`）。
- 与 Android 端暂不互通（数据独立存放在 Web 版自己的 PostgreSQL 表与 S3 前缀下）。
