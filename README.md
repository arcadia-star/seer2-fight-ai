# Seer2 DSL 效果编辑器与确定性对战引擎

一套面向回合制精灵对战（赛尔号 2 / 约瑟传说规则体系）的 **零前端构建、零运行时第三方依赖** 全栈原生 ES Module 工具链：

- **`editor/`**：可视化 DSL 规则与静态数值配置编辑器（事件/函数/类型定义、词条库、技能/印记/纹章/特性/天气/系统效果、语法校验与自动补全、AI 辅助补全）。
- **`battle-engine/`**：与 DSL 1:1 对应的确定性对战引擎与交互式调试面板（4+1 技能编队、IV/EV/性格配点、只读计算属性明细与两段式 `lazy` 结算、随机种子确定性回放时间轴、训练沙盒）。

两者共享同源服务与实时同步通道：在编辑器里改完任意 DSL 逻辑或静态数值后，对战页即可收到热更新通知，重开对局立即生效。

---

## 目录结构

```text
.
├── editor/                         # DSL 规则与静态配置编辑器
│   ├── client/
│   │   ├── index.html              # 编辑器入口（含内嵌「对战演练」页签 #battle）
│   │   ├── data/
│   │   │   ├── demo.json           # DSL 规则配置（Hooks/词条/技能/印记/系统效果等）
│   │   │   └── static-config.json  # 静态数值配置（精灵/技能数值/印记属性/性格/道具/克制表）
│   │   └── src/                    # 数据模型、类型校验、自动补全、虚拟列表与视图组件
│   ├── docs/
│   │   ├── engine-runtime.md       # 战斗引擎运行期内核契约
│   │   └── damage-dsl.md           # 伤害 8 阶段管线 DSL 设计规范
│   ├── server/server.mjs           # 零依赖 Node 静态服务 + /battle/ 挂载 + AI 代理
│   └── tests/                      # 32 项自动化测试（模型/补全/词条/DOM/回归）
│
└── battle-engine/                  # 确定性 DSL 对战引擎与对战面板
    ├── src/
    │   ├── compiler.js             # DSL 降级编译器（命名参数/类型字面量/状态写入路由）
    │   ├── config-store.js         # 只读 config 静态配置仓库
    │   ├── rng.js                  # Mulberry32 确定性伪随机数发生器
    │   ├── attr-pipeline.js        # 只读属性缓存（循环破环）+ 两段式 lazy 结算管线
    │   ├── engine.js               # 对战状态机、Hook 调度、8 阶段伤害管线、回放与沙盒
    │   └── constants.js            # 属性/类别/操作符常量与展示格式化
    ├── client/                     # 4+1 编队、IV/EV 分配表、对战面板、时间轴回放与沙盒 UI
    ├── server/server.mjs           # 独立运行静态服务（默认 5179 端口）
    └── tests/engine.test.mjs       # 14 项引擎核心自动化测试
```

---

## 系统架构

### 1. 整体数据流与编辑器联动

```mermaid
flowchart LR
    subgraph Editor["editor (端口 5178)"]
        Store["store.js (DSL 内存 / localStorage)"]
        Static["static-store.js (静态数值)"]
        UI["编辑器 UI + 内嵌 #battle 页签"]
        Server["editor/server/server.mjs"]
    end

    subgraph Data["持久化文件"]
        Demo["demo.json"]
        SConfig["static-config.json"]
    end

    subgraph Battle["battle-engine (/battle/ 或独立 5179)"]
        Compiler["compiler.js (DSL 编译)"]
        CStore["config-store.js"]
        Pipeline["attr-pipeline.js (只读 attr + 两段式 lazy)"]
        Engine["engine.js (确定性状态机 + 8 阶段伤害)"]
        BattleUI["编队 / 对战 / 计算明细 / 时间轴回放 / 沙盒"]
    end

    Demo --> Server
    SConfig --> Server
    Server -->|静态资源 & /battle/ 路由| UI
    Server -->|/data/*.json| BattleUI
    Store & Static -->|BroadcastChannel / postMessage 实时推送| BattleUI
    BattleUI --> Compiler & CStore
    Compiler & CStore --> Pipeline & Engine
    Engine -->|只读快照 getViewState| BattleUI
```

- **唯一真相源**：所有默认游戏规则（体力/怒气初始化、行动选人、命中公式、攻防伤害、受击怒气、死亡/全灭判定、换场清怒、回合末流逝等）均以系统效果（`system:101`～`system:705`）写在 `demo.json` 中，引擎内核仅负责 Hook 调度、因果栈、不可重入与确定性状态机，详细内核契约见 [editor/docs/engine-runtime.md](editor/docs/engine-runtime.md)。
- **实时联动不破坏对局**：
  - 在**编队页**收到编辑器更新时，自动重新编译并刷新技能/数值预览；
  - 在**对战中**收到编辑器更新时，保持当前对局快照不被中途污染，顶部弹出更新提示条，点击「应用最新配置并重开本局」即可按当前编队与种子重开生效（包括开发模式下的纯内存编辑）。

### 2. DSL 规则体系规模

当前 `editor/client/data/` 已包含完整可运行的配置规模：

| 模块 | 数量 | 说明 |
| --- | ---: | --- |
| 事件 Hook | 14 | 8 个流程 Hook + 6 个属性/伤害/变更 Hook |
| 原生 / 内置函数 | 5 + 5 | `changeAttr` / `dealHurt` / `reflectHurt` / `splitHurt` / `replaySkillEffects` + 数学/随机内置函数 |
| 扩展函数 | 21 | 纯 DSL 编写，防重复逻辑（如 `hasActedThisRound`、`isFromSystem`、`countConsecutiveHits` 等） |
| 系统效果 | 20 | `system:101`～`system:705`，覆盖开局、回合、状态联动、属性初值/约束、行动与伤害结算 |
| 通用词条 | 664 | 技能 376 / 印记 170 / 纹章 45 / 特性 69 / 天气 4 |
| 游戏对象 | 1,489+ | 精灵 157 / 技能 1,063（1,062 已实现）/ 印记 228 / 纹章 78 / 特性 78 / 天气 22 / 性格 25 / 道具 193 |

### 3. 核心战斗引擎设计

- **只读 `attr` + 两段式 `lazy` 结算（`battle-engine/src/attr-pipeline.js`）**
  1. `readPetAttr` / `readSkillAttr` 永远纯只读（带循环依赖重入保护缓存），严禁触发副作用或 `rand*`，并返回完整修正链供面板展示（如 `add 100（印记：xx）`、`sub 15（印记：命中下降）`、`add ?（技能：戏法零式 · Lazy 待结算）`）。
  2. 战斗正式取值通过 `settleSkillAttr` 执行三步流程：**只读收集登记项 → 在只读上下文之外执行满足条件的未结算 `lazy` 并缓存 `{ ok, value }` → 清缓存后纯只读重算合并结果**（已结算项不再重验 `condition`，确保消耗印记后仍能保留本次加值）。`priority` / `anger` 按回合缓存，其余技能属性按轮次缓存。
- **8 阶段伤害管线（`onDamageAttr`）**
  - 按 `calculate` → `split` → `immune` → `nullify` → `absorb` → `shield` → `survive` → `apply` 依次结算，派生伤害（平分/反弹/自损）进入 FIFO 队列避免递归串值，详见 [editor/docs/damage-dsl.md](editor/docs/damage-dsl.md)。
- **因果来源栈与最高优先级终止**
  - 每次嵌套事件自动将触发者压入 `arena.sourceStack`（栈顶为直接调用者，供 `isFromSystem(system:301/302/401)` 精准区分因果）；任意时刻写入 `arena.end != 0` 立即中断传播，完成无效果结算收尾后整局仅触发一次 `onGameEnd`。
- **100% 确定性回放**
  - 基于 Mulberry32 种子 PRNG + 完整 `actionHistory` 记录，支持导入/导出战报 JSON 及毫秒级时间轴步进回放（`BattleEngine.fromReplay(..., upToStep)`）。

---

## 快速开始（本地开发）

### 环境要求

- **Node.js 22+**（运行 `editor` 默认脚本中的 `--use-env-proxy`；若使用 Node 18/20，可直接运行 `node server/server.mjs`）
- 现代桌面浏览器（Chrome / Edge / Firefox / Safari）

### 方式一：单服务同时启动编辑器 + 对战引擎（推荐）

```bash
cd editor
npm run dev
```

- 编辑器首页：<http://127.0.0.1:5178/>
  - 左侧导航栏点击 **「系统 → 对战演练」** 即可在编辑器内直接开战；
  - 也可点击「新标签页打开（分屏）↗」或直接访问 <http://127.0.0.1:5178/battle/> 进行双屏实时联动调试。
- 自定义端口：`node server/server.mjs --port=8080` 或设置环境变量 `PORT=8080`。

### 方式二：单独启动对战引擎

```bash
cd battle-engine
npm run dev
```

- 独立对战页：<http://127.0.0.1:5179/>（支持 `--port=xxxx`）

### 运行自动化测试

```bash
# 1. 对战引擎测试（零依赖，14 项核心用例）
cd battle-engine
npm test

# 2. 编辑器全量测试（首次需安装开发依赖 jsdom，共 32 套测试）
cd ../editor
npm install
npm test
```

---

## 部署方案

运行时应用本身**无需编译打包、无数据库、无后端业务状态**（编队与本地编辑存在浏览器 `localStorage`，配置和战报支持 JSON 导入导出），可根据是否需要 AI 补全代理选择以下三种部署方式：

### 方案 A：Node 进程部署（完整功能，含 AI 补全代理）

适用于内网服务器、VPS 或容器环境，单进程同时承载编辑器、对战引擎与本地 OpenAI 兼容转发接口（`/api/openai/v1/*`）。

1. **直接运行 / PM2 托管**

```bash
# 将仓库拉取到服务器（无需 npm install，生产运行零依赖）
cd editor
PORT=5178 node server/server.mjs
```

> 注意：`editor/server/server.mjs` 默认监听 `127.0.0.1`，如需对外网/局域网暴露，建议在前面加一层 Nginx / Caddy 反向代理，或将 `server.listen(PORT, '127.0.0.1')` 改为 `'0.0.0.0'`。

2. **Nginx 反向代理示例**

```nginx
server {
    listen 80;
    server_name seer2.example.com;

    location / {
        proxy_pass http://127.0.0.1:5178;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 120s; # AI 流式响应预留超时
    }
}
```

### 方案 B：纯静态托管（Nginx / Caddy / 对象存储 / Cloudflare Pages）

如果不需要编辑器内的服务端 AI 代理（`/api/openai/v1/*`），整套编辑器与对战引擎完全运行在浏览器端，可直接用 Nginx 静态托管，零 Node 进程成本：

```nginx
server {
    listen 80;
    server_name seer2.example.com;

    # 编辑器静态资源（含 /data/demo.json 与 /data/static-config.json）
    root /srv/seer2-fight-ai/editor/client;
    index index.html;

    location = /battle {
        return 302 /battle/;
    }

    location = /battle/ {
        alias /srv/seer2-fight-ai/battle-engine/client/index.html;
        default_type text/html;
    }

    location /battle/ {
        alias /srv/seer2-fight-ai/battle-engine/;
        add_header Cache-Control "no-cache";
    }

    location / {
        try_files $uri $uri/ /index.html;
        add_header Cache-Control "no-cache";
    }
}
```

> 说明：`/` 与 `/battle/` 保持同源后，浏览器内的 `BroadcastChannel`、`postMessage` 和 `localStorage` 实时联动依然 100% 生效。

### 方案 C：Docker 容器化部署

在仓库根目录编写精简 `Dockerfile` 即可一键构建极小镜像（无需安装任何 npm 包）：

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY editor ./editor
COPY battle-engine ./battle-engine
WORKDIR /app/editor
ENV PORT=5178
EXPOSE 5178
CMD ["node", "server/server.mjs"]
```

> 若容器对外直接映射端口，请确认 `server/server.mjs` 的监听地址已调整为 `0.0.0.0`（或由宿主机反代转发）。

---

## 延伸文档

- [editor/README.md](editor/README.md)：编辑器详细功能、快捷键与参数约定
- [editor/docs/engine-runtime.md](editor/docs/engine-runtime.md)：战斗引擎运行期内核契约
- [editor/docs/damage-dsl.md](editor/docs/damage-dsl.md)：伤害 8 阶段管线与穿透/防循环矩阵
- [battle-engine/README.md](battle-engine/README.md)：对战引擎独立启动与核心特性说明

### 阵亡事务事件（onBeforeFaint / onFaint）

- `onBeforeFaint(target)`：实际 HP 从正数扣减到 <=0、既有伤害拦截与锁血阶段结束后、体力写入及 alive=0 之前触发。也允许显式 alive=0 请求进入同一个保命事件。设置 `eventFaint.reviveHp = 正数` 请求保命，按最大体力约束；首个成功请求生效，后续保命词条不再执行。此为保命事务，不把精灵短暂标为阵亡，未发生真实阵亡就不触发 onFaint。
- `onFaint(target)`：真实 alive 从 1→0 后且本次 HP/伤害事务最终胜负判定之前触发。不能用 reviveHp、alive 或 arena.end 直接复活/抢占判胜；需保命的机制使用前一事件。
- 两类事件内的 `eventFaint` 为因果快照：sourcePid、targetPid、skillId（实际技能来源；无则0）、sourceBuffId、channel（非伤害直接扣血为 direct）、damage（含溢出扣减）、hpBefore、hpLoss（不含溢出）、critical、round、turn。target=self 是受害者自身持有的效果，target=oppo 是实际伤害来源持有的效果，target=this 为实际来源技能自己的效果。来源不明的 victim 自身事件可读取当前对手，但不会把当前对手误判为击败者。自损不触发自己的击败技能效果。
- `onFaint` 可使用 `dealHurt(self,oppo,amount,fixed)` 等合法伤害通道触发真实阵亡反击；该伤害仍归入最外层阵亡事务，未允许在 `onBeforeFaint` 发起伤害。
- 保留已有系统 202/203 的 HP、alive 和对局结果规则。203 的胜负结算延迟至最外层的 HP/伤害事务完成，包含嵌套阵亡、已排队反弹/分摊等；同事务双方全灭为平局。不同独立行动之间继续正常终止。沙盒直接设置 HP 仍绕过战斗事件。
- 编辑器的事件参数、上下文成员补全、只读验证及词条分组同步支持；战斗测试 `battle-engine/tests/faint-events.test.mjs` 验证保命一次、末只与有替补的阵亡、直接 HP 损失、嵌套阵亡与队列反伤平局、真实配置击败奖励。

### 补充 DSL：克制倍率与命中段威力

- `onSkillAttr(typeRate)`：克制百分比为精确小数，100 = 1 倍。沿用普通属性修饰器（例如 `changeAttr(nlt,100)`）；可改变 0 免疫，强克制不得被下限操作降低。旧战报整数倍率字段保留，预览提供精确值。
- `onMoveStart(target)`：每个实际命中的逻辑攻击段，在浮动与暴击随机值已选定、该段攻防威力计算前调用；`this` 当前技能，`self` 攻击方持有来源，`oppo` 受击方持有来源。`eventMove.index` 从 1 起，`count` 为连击段数，`critical` 为本段实际 0/1，`sourcePid/targetPid/skillId/typeRate` 只读，`power` 可写。例如 `if(eventMove.critical==0){eventMove.power += 35;}`。预览复用同一纯计算，不重新掷骰或消耗 Lazy 资源。本接口不拆分原 Turn 汇总扣血、动画和伤害后事件。暂只提供段级威力计算，不提供段级副作用。

- `self.consumeBuffOnce(buffId,count)`：仅实际执行技能自身的属性 Lazy 可调用。一次 Turn 内，同一精灵、技能、印记、数量多次请求返回首次足量消耗结果（含失败）；不同 Turn 重新判断。普通 `consumeBuff` 保持原语义。用于同一费用同时改变命中、威力等属性；禁止在预览或先制排序时付费。
- `onWeatherChange()`：场上存活精灵持有的效果及系统监听真实环境变更，`eventWeatherChange.before/after/sourcePid/skillId` 只读；天气先更新后触发，一致的天气重复设置不触发。初始天气和调试直接赋值不触发技能事件。
