# 效果编辑器

浏览器里的赛尔号效果配置编辑器。基础定义包含事件、函数、变量（含内置函数）；扩展定义包含扩展函数、通用词条，以及精灵属性和精灵性别的只读常量表；效果应用包含技能、印记、纹章、特性、天气环境、精灵与系统效果。示例配置保存在 `client/data/demo.json`，页面首次打开时加载它。常规编辑保存在浏览器 `localStorage`，可在导入导出页面下载 JSON。

这是原生 HTML、CSS、JavaScript ES Module 项目，没有 React、JSX 或前端打包步骤。`client/index.html` 加载 `client/src/ui/app.js`，页面组件使用 `client/src/ui/dom.js` 创建 DOM；`server/server.mjs` 用 Node 提供静态文件和 AI API 转发。

## 运行

```bash
cd editor
npm run dev
```

默认地址为 <http://127.0.0.1:5178/>。可用 `node server/server.mjs --port=8080` 更换端口。服务端同时提供 `client/` 下的静态文件和本地 AI API 转发；AI 补全需要在“网页设置（本地）”填写 Base URL、API Key 和模型名。设置仅保存在当前浏览器。

“开发模式”会从 `client/data/demo.json` 加载配置，编辑只保存在内存中，刷新即恢复文件内容。

## 条件与状态函数约定

“基础定义 → 变量”（`#variables`）展示内置的 `self`、`oppo`、`arena` 结构体。`self.pid` 是只读的对战精灵标识，`self.alive` 是存活状态。使用 `self.hp` 读取体力、`oppo.type1` 和 `oppo.type2` 分别读取主属性和副属性、`self.atkStage` 读取物攻能力等级；命中、闪避等级分别为 `accuracyStage`、`evasionStage`，物防、特攻、特防、速度等级分别为 `defStage`、`spkStage`、`spfStage`、`spdStage`。存活状态、当前体力、最大体力、怒气和这七项能力等级支持 `+=`、`-=`、`=`，例如 `self.hp += 100`、`self.mhp = 500`、`oppo.defStage -= 1`；其他精灵字段只读。`self.buff(buff:1000).count` 读取印记数量或点数，`.round` 读取剩余回合。两项都支持直接写入，印记不存在时读取为零。可通过 `attach`、`clear`、`consume`、`remove` 等方法操作印记。`sticky` 是只读标记，表示数量耗尽时仍保留印记。`arena.weatherId` 读取当前天气，仅支持 `=` 修改，例如 `arena.weatherId = weather:20002`。`onPetAttr` 事件保持原有用途。

`buff(buffId: number)` 接收数值 ID。代码中的 `buff:100` 是表示数字 `100` 的印记字面量，`buff:` 前缀用于标识印记、补全及名称展示；它不是字符串。配置中的关联 key 仍使用带前缀的文本。

“基础定义 → 变量”（`#variables`）也展示 `max(a,b)`、`min(a,b)`、`rand100(rate)`、`randRange(min,max)` 的函数声明、返回值和用途注释。这四项可用于所有事件，不写入配置文件；旧工程中的同名函数定义在导入或恢复时自动移除，代码调用方式保持不变，补全、校验和 AI 上下文仍可使用它们。

事件、函数、扩展函数卡片上的使用次数可点击查看引用。弹窗按类别分组，支持搜索名称、标识、事件和代码，右侧展示所选代码块。次数按代码块统计，同一块多次调用计一处，词条实例不重复展开；字符串和注释中的伪调用不计入。

以下函数在配置中登记，由战斗运行端提供实际实现。

| 函数 | 语义 |
| --- | --- |
| `isSwitchedIn()` | 当前精灵本次上场是否来自替换；首发上场返回假，离场后重新判定。 |
| `isFirstSkillUse()` | 当前精灵是否正在本次上场后第一次使用技能，按任意技能计数；离场重置，在当前技能使用计数更新前判断。 |
| `isActingFirst()` | 当前行动是否先于对手执行；可用于属性计算和默认技能效果。 |
| `transferPetState(source,target,state,type)` | 把来源精灵指定能力的阶段变化转给目标，并解除来源对应的阶段变化；`state` 支持 `&` 组合，`type` 为 `add`（强化）、`sub`（弱化）或 `all`。 |
| `clearPetAbnormalBuffs(target)` | 解除目标的不良状态印记；普通印记和能力弱化不在此函数的清除范围内。 |
| `ctxAddDamagePct(percent)` | 当前造成伤害增加指定百分比，例如 `50` 表示乘以 `1.5`，用于 `onPetDamage`。 |
| `ctxSubDamagePct(percent)` | 当前造成伤害减少指定百分比，例如 `25` 表示乘以 `0.75`；结果最低为零，用于 `onPetDamage`。 |

“替换上场首次使用时，威力X倍”同时判断 `isSwitchedIn()` 和 `isFirstSkillUse()`，即替换上场后的第一次技能行动生效。

“待确认”筛选按子页分别保存在浏览器本地，刷新后恢复；开发模式也保留这些界面偏好。

“效果应用 → 系统效果”（`#system-effects`）使用独立的 `systemEffects` 集合，唯一标识格式为 `system:101`（按模块分段：`1xx` 流程、`2xx` 状态联动、`3xx` 伤害链、`4xx` 换场、`5xx`～`7xx` 属性与行动结算）。字段与技能、印记一致：`key`、`name`、`tips`、`effects` 和可选的 `reviewed`，支持引用词条和自定义效果。与 DSL 配套的引擎运行期内核契约见 [战斗引擎运行期契约](docs/engine-runtime.md)。

定义、词条、效果应用列表及引用词条弹窗按可视区域渲染，滚动时加载附近的行；上下键仍按完整筛选结果移动。各子页分别保留搜索、选中项和滚动位置。

精灵属性和性别常量表分别位于 `#pet-types`、`#pet-genders`，仅作只读参考。伤害 8 阶段管线设计见 [伤害 DSL 设计规范](docs/damage-dsl.md)。

精灵属性沿用配置中的 Type 数值，使用 `petType` 参数类型；性别使用 `1`（雌性）、`2`（雄性），使用 `petGender` 参数类型。引用词条时按名称选择，配置仍保存数值，枚举项自动来自对应常量表。

## 检查

```bash
npm install
npm test
```

测试覆盖数据模型、代码补全、AI 请求、本地转发及界面交互。

## 主要文件

| 文件 | 用途 |
| --- | --- |
| `client/index.html` | 浏览器入口 |
| `client/data/demo.json` | 默认配置与技能数据 |
| `client/src/model.js` | 配置模型、规范化和渲染 |
| `client/src/store.js` | 状态、浏览器存储、导入导出 |
| `client/src/styles.css` | 页面样式 |
| `client/src/completion.js` | 代码补全与诊断 |
| `client/src/ui/` | 页面和编辑器组件 |
| `client/src/ai.js`、`client/src/ai-settings.js` | AI 请求及本地设置 |
| `server/server.mjs` | 本地服务与 API 转发 |

快捷键：`Ctrl/Cmd+S` 下载当前工程 JSON；`Ctrl/Cmd+Z` 撤销；`Ctrl/Cmd+Shift+Z` 或 `Ctrl+Y` 重做。

弹窗打开时，键盘操作仅作用于当前弹窗；代码编辑器的撤销、重做只修改弹窗内草稿，保存后才写入工程。
