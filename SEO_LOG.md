## 2026-09-15 — Rummage 摸金模式

- 新模式 📦 Rummage：封仓储位出价（只给走廊线索，不给物品清单）→ 逐件掏宝 → 偶发 picker 报价（先报价后揭市场价，Sell/Keep）→ 以 P&L 对出价结算
- 不改 daily 5 件猜价 / 排行榜 / Close Call / Battle Royale；纯前端，Worker 无改动
- 日更 rummage 种子 `rummage-YYYY-MM-DD`，localStorage 可中途续挖

## 2026-09-07 — 行为埋点上线（Worker D1 + track）

- PR: https://github.com/Jeromelll/priceguessinggame/pull/1 → merged `c491e7a`
- D1 `pgp-db`: 建表 `events` / `events_rejected`（schema.sql remote execute）
- Worker `pgp-edge` Version ID: `d970c6e2-0d91-46ec-8abf-66f09e9a06e2`（含 `POST /api/evt` + server `page_view`）
- Pages: `https://7dc6ad8d.priceguessinggame.pages.dev`（app.js `track` 挂点）
- 白名单: `page_view` / `game_start` / `game_complete` / `round_abandon` / `share`（无 `score_submit`）
- 冒烟: POST 合法事件→events；未知 `not_a_real_event`→events_rejected `not_in_whitelist`；HTML GET→page_view
- 无 GA4

# SEO_LOG — priceguessinggame.com

> 惯例照 image-to-base64：目标词、决策依据、迭代记录留档。

## 立项依据（2026-09-04）

- **三轮验证闭环**（存档 `~/webcafe/marketing/daily-auction/`）：
  - QA1（哥飞 SEO Agent）：6 词 5 个 KD<40，price guessing game KD 4.6 内容真空；竞品 costcodle/guesstheprice 体验分 6-11/100 → 蓝海早期，"条件可行"
  - QA2：EMD 域名实测可注册；对标 guesstheprice.net（DR26 月访 2.1 万，靠非品牌词吃量）验证小站可行；playauctiongame -48% 为品类稳定性警示
  - QA3（Keyword Planner 官方）：guess the price / guess the prize 官方 5,000 档、YoY +900%、Low 竞争、organic share 0 → 判据过关，开
- **域名**：priceguessinggame.com，2026-09-04 Cloudflare Registrar API 注册，$10.46/年，auto_renew 开

## 目标词矩阵

| 词 | 官方月搜档 | 角色 |
|---|---|---|
| guess the price | 5,000（+900% YoY） | 主战词，首页 H1/Title/正文覆盖 |
| guess the prize | 5,000（+900% YoY） | 首页正文自然带出 |
| price guessing game | 待补查 | EMD 域名本体，Title 首位 |
| guess the price game | 500 | H2/FAQ 覆盖 |
| auction game | 500（CPC $0.83–4.15） | 首页"auction"语义 + 后续独立内页候选 |
| bid game / bidding games online | 500/50（CPC 高位 $17.19） | 变现锚点参考 |

## 页面策略（MVP v1）

- 单页：游戏本体 + How to Play + FAQ（JSON-LD FAQPage + WebApplication）
- 每日题目确定性（日期种子），`?d=YYYY-MM-DD` 存档模式预留
- 纯静态零依赖零外部请求（LCP 最优），系统字体栈，无 JS 框架
- 待办候选：多语言（哥飞防老第 6 步）、auction game 独立内页、每日新主题内容页对冲品类下行（QA2 待办 3）、AdSense（新域名先养原创再申）


## 2026-12-27 — v4「赌石箱」Daily Containers 上线

- 首页主视角改为 Daily Containers：每天 3 个确定性密封集装箱（`v4-box|YYYY-MM-DD|i` 种子），线索 = 港口/重量/封条/破损/残缺装箱单；标价 $60–$400；$20 X-ray 揭示件数 + 高价值信号；买后逐件开箱（2–5 件，按价值升序，稀有度 junk/common/valuable/rare/legendary，传说约 2%）；已开 ≥1 件可按确定性 50–70% 折价系数整箱转卖；$500 本金，结算 = 最终本金 / ROI。
- 规则唯一源 `v4-core.js`（浏览器 ESM 与 Worker 共用），`data.js` ↔ `worker/items.mjs` 411 件物品镜像（新增 163 件，补齐垃圾/普通/值钱/稀有/传说）。
- 新增 `box_scores` 表 + `POST /api/box/score`（服务端按 actions 重算结算、防作弊）+ `GET /api/box/leaderboard`（每日 ROI 榜 + 历史最佳单日）。OAuth 合并同步 `box_scores`；`/api/evt` 白名单新增 box_inspect/box_buy/box_open/box_cashout/collection_view。
- 图鉴（rare+legendary，localStorage）、断点续玩、7 天 streak、分享卡 canvas、好友挑战 `?boxchallenge=CAPITAL&d=DATE`、EN/中文切换、音效开关；保留 Price Guess / Higher-Lower 次要模式。
- SEO：title/description/OG/JSON-LD FAQ、llms.txt、sitemap lastmod、privacy 同步更新；新增 `worker/v4.test.mjs`（种子确定性、结算、转卖边界、镜像一致、Worker 接口）。

## 2026-12-28 — v4 首局漏斗与结算修复

- 根因：`v4-core.js` 的 `settle()` 假设玩家按箱子编号顺序游玩。实际页面允许任意顺序买箱，先买 #3（$400）再用收益买 #1 的合法玩法会被按编号重放判为 `action after day ended`；`finishDay()` 因此失败，界面停在未结算状态，`box_scores` 0 条、分享不可达。另：`game_start` 在页面加载即触发，把未交互访问算作开局；开完一箱后必须逐个跳过剩余箱才结算；存档挑战日（`?d=`）不提交分数。
- 改动：`settle()` 改为按合法性尝试 3 箱游玩顺序（含 X-ray 费用与未及箱结算）；开箱结果卡新增主按钮「Finish day & see results」并自动跳过剩余未处理箱，棋盘已处理至少一箱时显示「Finish day」；存档挑战日也提交 `box_score`，提交失败显示重试提示；`game_start` 改为首次 box 操作触发；买箱按钮文案改为「Buy & open $X」。
- 测试：`node --test worker/v4.test.mjs worker/indexnow.test.mjs worker/oauth.test.mjs` 16/16 通过；新增乱序结算、未及箱 X-ray、Worker 乱序/存档提交回归用例；本地浏览器跑通进站→买箱→开箱→结算→分享，并验证线上默认 tab 与按钮。
- 部署：Pages `https://6fe3eadd.priceguessinggame.pages.dev`（app.js/index.html/style.css/v4-core.js 4 文件更新）；Worker `pgp-edge` Version ID `79c03fa5-1692-4ab5-8e8b-4e7c0741808c`；线上回读 `/`、`/app.js`、`/v4-core.js`、`/style.css` 均命中新内容，乱序提交探针返回 `bad pid`（新结算生效，无写入）。

## 2026-12-29 — GEO 首页改写（ChatGPT 自然提问直答）

- 目标问题：「What is a free price guessing game I can play online without signing up?」「Is there a game where you guess the price of things?」
- 首页改动：H1 改问题式「What Is the Price Guessing Game?」；H1 下、游戏 UI 前加静态直答 2 句（free browser price guessing game / guess the price game、三模式与关键数字、免下载免注册），禁用 JS 可读；Title/Description/OG/Twitter 同步问题导向并保留 price guessing game / guess the price game / Daily Containers 语义。
- 新增：三模式对比表（Price Guess / Higher-Lower / Daily Containers：猜什么、每局时长、登录、规则）与 411 件 item bank、3 箱/天、$500、$20 X-ray、2–5 件/箱、cash out 50–70%、legendary 约 2%、Price Guess 5 件/局、Higher/Lower 6 次猜进 5% 等可核对数字；Price Guess 5 步小节；Where Do the Prices Come From 估算口径/来源/日期；可见 Last updated: 2026-12-29；H2 全部改问题式；FAQ 14 问与 FAQPage JSON-LD 对齐；新增 HowTo JSON-LD（Price Guess 5 步），保留 WebApplication JSON-LD；claim 旁 inline citation 指向 /data.js、/v4-core.js 与文内区块。
- 爬虫与索引：robots.txt 显式 Allow GPTBot / OAI-SearchBot / ChatGPT-User / ClaudeBot / PerplexityBot / Googlebot / Google-Extended / CCBot；llms.txt 更新三模式核心数字与 #modes / #price-guess / #how-to-play / #prices / #faq 核心页；sitemap lastmod 改 2026-12-29。
- 样式：style.css 增加 direct-answer / last-updated / 可横向滚动对比表样式，390px 下页面不溢出（表格在容器内横滚）。
- 验证：`node --test worker/v4.test.mjs worker/indexnow.test.mjs worker/oauth.test.mjs` 16/16 通过；JSON-LD 3 块解析通过、FAQ 14 问与可见 FAQ 一致；本地与线上无头 390×844 / 1440×900 实玩 Daily Containers（买箱→开箱→cash out→结算）、Price Guess、Higher/Lower，console error 0、无横向溢出；线上回读新首句/对比表/3 个 JSON-LD/robots/llms/Last updated 均命中。
- 部署：Cloudflare Pages Production `https://63305cd8.priceguessinggame.pages.dev`（自定义域 https://priceguessinggame.com/ 回读新内容），commit `49a43aa`（分支 Jeromelll/geo-priceguessinggame）；Worker 无改动未重部署。
