# 战斗引擎运行期契约

> 定位：配合当前 DSL 配置（`client/data/demo.json`、`client/data/static-config.json`）与内置类型定义（`client/src/battle-types.js`、`client/src/event-types.js`），仅规定 DSL 代码本身无法表达的引擎内核运行期规则。所有默认游戏公式、状态联动、命中与伤害计算均以 `system:101`～`system:705` 为准，本文不重复定义。

---

## 1. 初始化与基础约定

- **阵营、站位与 PID**：
  - 固定两支队伍：`team = 1`（左方，同条件打破优先）与 `team = 2`（右方），每队 `1～6` 只精灵。
  - `seat` 决定每队对战位数量：`0` 按 `1` 处理，`1` 仅主战位，`2` 为主战位 + 副战位，其他值初始化失败。
  - `position`：`0` 备战、`1` 主战、`2` 副战；开局按队伍顺序依次填入主战、副战（若 `seat == 2`），其余备战。
  - `pid` 按所属方和队伍序号（从 `1` 起）分配：左方 `101～106`，右方 `201～206`；换位或换场后 `pid` 永不改变。
- **开局装载顺序**：
  1. 引擎按对局输入装入静态配置快照（不随热更新改变）、随机种子、初始天气 `arena.weatherId`、精灵基础字段（`alive = 1`、`hp = 0`、`mhp = 0`、`anger = 0`、全部能力等级为 `0`）以及初始对战位精灵的 `appearedRecords`。此阶段不触发对局结束判定。
  2. 加载初始已生效外部来源：初始天气、全部精灵的特性、非零纹章、数量 `> 0` 的携带道具。
  3. 触发 `onGameStart`（执行 `system:101` 初始化体力、`system:102` 初始化怒气，以及各初始来源的开局效果），捕获初始出场快照 `pet.entry`（`hp`、`anger` 及全部能力等级），此后正式启用 `system:203` 结束判定。
- **数值与确定性**：
  - DSL 状态字段、变量与返回值类型为 `i32`。算术表达式按中间浮点运算，在写入 `i32` 字段或传入 `i32` 参数时向下取整（`floor`）。
  - 全部 `rand100` / `randRange` 调用由本局初始种子驱动的确定性伪随机序列产生；相同初始化数据、用户输入、效果顺序与随机种子必须产生完全一致结果。
  - `hp` 与 `alive` 相互独立：`hp` 允许扣为负数，写入时不截断为 `0`；治疗非存活精灵不会自动复活，复活须显式执行 `alive = 1`。

---

## 2. 主流程与行动循环

```mermaid
flowchart TD
    GS["onGameStart"] --> RS["onRoundStart (round += 1, turn = 0)"]
    RS --> INPUT["等待并冻结双方选招 / 换场"]
    INPUT --> SELECT["onTurnSelect (重置 nextMovePid = 0)"]
    SELECT -->|"nextMovePid > 0"| TSTART["turn += 1, 初始化 currentTurnRecord / actionEvent → onTurnStart"]
    TSTART -->|"actionEvent.blocked == 0"| SKILL["加载本次技能行动效果 → onSkillDefault (any → hit/miss/critical)"]
    TSTART -->|"actionEvent.blocked != 0"| TEND["onTurnEnd → 归档 currentTurnRecord 到 turnRecords"]
    SKILL --> TEND
    TEND --> SELECT
    SELECT -->|"nextMovePid <= 0"| REND["onRoundEnd"]
    REND --> RS

    END["任一时刻写入 arena.end != 0"] --> STOP["立即中断效果传播"]
    STOP --> FINALIZE["无效果结算收尾"]
    FINALIZE --> GEND["onGameEnd (整局仅一次)"]
```

- **选招与换场阶段**：双方为存活对战位精灵提交选招（写入 `selectedSkillId`、`selectedTargetPid`）或换场。前端 UI 可读取 `pet.skill(id).enable` 展示技能可用/置灰状态；若选了 `enable == 0` 的技能（如全部技能均不可用），允许提交并按 `selectedSkillId = 0`（空过）处理。主动换场（`reason = switch`）前引擎校验 `pet.canSwitch`（默认 `1`，经 `onPetAttr(canSwitch)` 结算；`<= 0` 时禁止主动换场，但阵亡补位 `reason = faint` 不受限制）。换场时触发 `onPetChange(out)`（`eventPetChange.next` 指向即将上场的精灵），切入主战位并捕获新上场精灵的 `pet.entry` 快照，再触发 `onPetChange(in)`（`eventPetChange.prev` 指向刚被替换下场的上一只精灵），并将新上场精灵写入 `arena.appearedRecords`。
- **行动判定（`onTurnSelect`）**：每次进入前引擎先重置 `arena.nextMovePid = 0`，由 `system:701`（校验 `pet.skill(selectedSkillId).enable > 0` 与目标存活，再按先制 / 速度 / 站位 / 阵营择优）及外部效果写入下一行动者。Hook 结束前引擎做硬校验：目标必须存活、位于对战位且本回合尚未行动，不满足时视作 `<= 0` 并转入 `onRoundEnd`。
- **行动上下文与 `blocked`**：
  - 确定行动者后，`arena.turn += 1`，初始化 `arena.currentTurnRecord`（`hit = -1`、`combo = -1`、`critical = -1`、`typeRate = 100`、`attackDamage = -1`、`damage = -1`）与 `actionEvent`（`blocked = 0`、`skillId = selectedSkillId`、`target = 选定或默认对手`），进入 `onTurnStart`。
  - 无论 `actionEvent.blocked` 是否为 `0`，只要未触发游戏结束，均须执行 `onTurnEnd` 并将 `currentTurnRecord` 归档至 `arena.turnRecords` 后清空 `currentTurnRecord`；由此保证 `hasActedThisRound(pid)` 为真，被拦截的精灵不会在同回合被 `onTurnSelect` 死循环重选。
  - `actionEvent.blocked == 0` 时，按 `onTurnStart` 结束后的最终 `actionEvent.skillId` 与 `actionEvent.target` 建立 `currentAction`，仅在本次行动期间加载该技能的行动效果，依次执行 `onSkillDefault(any)`（`system:703` 判定 `hit`/`combo`）→ 按判定结果触发 `onSkillDefault(hit | miss)` 及 `onSkillDefault(critical)`，行动结束后卸载该技能行动效果。

---

## 3. 游戏结束最高优先级

- `arena.end`（`0` 未结束、`1` 左方胜、`2` 右方胜、`3` 平局）一旦写入非零值即不可撤销。
- 引擎在以下检查点读取 `arena.end`：每个 Hook 开始前、每条候选效果执行前、嵌套事件返回外层前、以及任意效果写入 `arena.end` 之后。
- 一旦 `arena.end != 0`：
  1. 立即停止当前效果剩余语句，跳过当前 Hook 剩余候选效果以及所有尚未开始的嵌套/后续 Hook。
  2. 已完成状态写入的子事件按调用栈退出，仅执行**无效果结算收尾**（固化变更前值/后值/实际变化量、将实际非负掉血写入 `HurtEvent` 与当前行动记录和日志；严禁产生随机数、严禁发起新事件或触发 `after`/`onTurnEnd`/怒气奖励）。
  3. 全部收尾完成后，触发一次且仅一次 `onGameEnd`（其内部不再做结束拦截），随后终止主流程。

---

## 4. Hook 执行、不可重入与效果来源

- **候选列表快照**：每个 Hook 开始时按当时状态收集系统效果与已加载外部效果，按确定优先级排序固定。执行期间新增来源不插入当前候选列表（从下个 Hook 生效）；每条候选真正执行前重新检查来源有效性与触发条件，已失效或条件不再满足则跳过。已开始执行的单条效果默认执行完毕（除 `arena.end != 0` 外不会中途截断）。
- **单实例不可重入**：不可重入以单个运行时效果实例为单位（来源类型 + 所属对象 + 来源实例 + 具体效果块）。同一实例尚未执行结束时，嵌套事件再次调度它则跳过；同来源的其他效果块、不同精灵的同类来源及系统效果不受影响。
- **来源与运行时状态生命周期**：
  - 已加载来源包括：系统效果、精灵特性、非零纹章、数量 `> 0` 的道具、当前天气、已持有印记，以及行动期当前实际技能。
  - **阵营级光环与视角不变式**：带 `target` 参数的 Hook 除 `this` / `self` / `oppo` 外，支持 `selfTeam`（己方全队）、`oppoTeam`（敌方全队）与 `any`（全场任意精灵）。扫描 `selfTeam` / `oppoTeam` / `any` 时遍历 `arena.pets` 全部精灵（含备战与已阵亡精灵；如需仅在场或存活生效，可在效果内显式检查 `self.position > 0` / `self.alive > 0`）。所有块均保持 `self` 恒为来源持有者，并额外提供只读内置变量 `eventTarget: Pet` 指向当前事件被作用的目标精灵。
  - 来源增删改在对应状态写入完成后切换：新来源不追溯参与已完成的 `before` 阶段，失效来源不再参与后续普通 Hook；印记移除后触发 `onBuffChange(end)` 时，允许通过 `buff` / `eventBuff` 读取移除前快照。
  - 同精灵的同一种印记叠加数量或刷新回合时复用原实例及 `buff.vars`；消失后重新获得则创建新实例，`buff.vars` 重置。`skill.vars` 随对战内该精灵的技能实例持续保存。
- **因果来源栈（`arena.sourceStack`）**：引擎在执行每个效果块前压入对应 `EffectSource`，退出时弹出，供 `isFromSystem(...)` 等区分直接/间接来源（如 `system:302` 区分伤害扣血与直接扣血）。

---

## 5. 属性计算管线、缓存与局部效果

- **管线执行顺序**：
  - `onPetAttr` / `onSkillAttr`：依次执行 `phase = init`（产生初值）→ 按优先级逐条执行 `phase = modify`（`onPetAttr` 额外支持 `phase = post` 后置联动阶段，位于全部 `modify` 完成后，用于双攻取最高值等跨属性对齐）；每次有效修改后立即执行 `phase = clamp` 约束合法区间。其中精灵级属性 `immuneSideEffect`（初值 `0`）`>= 1` 时，自动跳过该精灵作为施法方（`self`）发出的所有 `sideEffect = 1` 负作用（涵盖 `changeAttr`、`pet.changeState`、`pet.attachBuff` 与 `dealHurt`，且在只读预览期同样跳过 `changeAttr(..., sideEffect = 1)`）；`canSwitch`（初值 `1`，约束 `0..1`）控制是否允许主动换场；`canChangeWeather`（初值 `1`，约束 `0..1`）任一在场存活精灵 `<= 0` 时阻止 `arena.weatherId` 变更；`featureEnabled`（初值 `1`，约束 `0..1`）`<= 0` 时屏蔽该精灵所有 `SourceKind::Feature` 特性效果块（且特性自身不参与 `featureEnabled` 求值以防递归）；技能级属性支持动态 `category` / `type1`（`system:601` 分别由静态配置初始化，驱动 `typeRate`、`currentAction`、本系加成与伤害预览）、`guaranteedCombo`（附加必中连击次数：`system:703` 普攻命中时累加，未命中且 `> 0` 时保底以该次数命中）、`selfAtkStage` / `selfSpkStage`（`system:601` 分别初始化为 `self.atkStage` / `self.spkStage`，`system:602` 约束 `-6..6`，与 `oppoDefStage` / `oppoSpfStage` 对称用于无视自身双攻弱化）、`attackMode`（初值 `0`，约束 `0..1`；`1` 时无视技能类别独立取 `max(effAtk, effSpk)` 与 `min(effDef, effSpf)`）、`oppoEvasionRate`（`system:601` 初值 `oppo.evasionRate`，`system:602` 约束 `0..100`，供特定类别/属性闪避与前端命中预览使用），以及 `typeRate`（`system:601` 按单/双属性克制表初始化，`system:602` 约束 `>= 0`）与 `criticalDamageRate`（`system:601` 初值 `200`，`system:602` 约束 `>= 0`）统一供 `system:704` 与前端伤害预览读取。技能支持静态标签 `tags: string[]` 与 `hasTag(tag)` 方法；`MonsterConfig` 提供族群/图鉴编号 `numbersId` 与精灵星级 `starLv`。
  - `onStateChange`：变更请求（字段直接赋值 `+=`/`-=`/`=` 或显式调用 `pet.changeState(attr, op, amount, *, sideEffect: i32 = 0, transferred: i32 = 0)`）先经 `phase = before` → `phase = clamp` → 唯一一次状态写入并固化 `eventStateChange`（含 `attr`、`before`、`sourcePid`、`amount`、`sideEffect`、`transferred`；`changeState` 返回 `after - before`）；仅当新旧状态不同时触发 `phase = after`（其中 `amount` 在 `add`/`sub` 为实际正数幅值、`set` 为 `after - before`）。`onStateChange` 的 `attr` 参数支持通配值 `anyStage`，匹配全部 7 项能力等级（`atk`/`def`/`spk`/`spf`/`spd`/`hit`/`eva`），可与 `eventStateChange.attr` 配合统一拦截或转移。`system:702` 在 `onTurnStart` 实际扣除的怒气自动记录到 `currentTurnRecord.angerCost` 与首次 `currentMoveRecord.angerCost`；换场离场 `onPetChange(out)` 延后 `system:401`（扣减 20% 怒气并将剩余 80% 继承给 `eventPetChange.next`，持有换场保怒印记如飞旋阵时免扣 20% 全额继承，随后离场精灵怒气归零；主动换场与阵亡补位均适用）与 `system:402`（清异常/不良）至精灵自身 `out` 钩子之后执行。
  - `onBuffChange`：施加前先结算 `phase = before, attr = blocked`（结果 `> 0` 即拦截施加；`eventBuff.sourcePid` 记录施加者 pid）；通过后先结算 `maxCount` / `maxPoint`（刷新已有印记时以 `when = change` 同步结算并在超限时立即截断）与印记元属性 `elapse` / `polarity` / `dispellable` / `copyable` / `shield`（`BuffConfig` 中四项覆盖字段可为 `null`/省略，由 `system:204` 按系统默认规则落为具体 `i32`：`polarity` 1~1999 为 `-1` 其余 `0`，`dispellable` `elapse > 0` 且 `< 20000` 为 `1`，`copyable` `elapse > 0` 且 `2000~19999` 为 `1`，`shield` `4000~4999` 为 `1` 其余 `0`），再按调用显式 `*Op` 或 `BuffConfig` 默认合并策略（`set` 覆盖 / `add` 叠加 / `nlt` 取较大）合并并结算 `round` / `count` / `point` / `value`（`system:204` 约束 `count` 非负与 `maxCount`、约束 `point` 的 `maxPoint` 并在省略回合或 `elapse == 0` 时补齐默认回合；`value` 不限制正负且不因 `<= 0` 消失）。可选参数 `sideEffect: i32 = 0` 透传至 `eventBuff.sideEffect`。写入后触发 `phase = after`（`start` / `change` / `end`，`end` 的 `reason` 区分 `round` / `count` / `point` / `remove` 并携带移除前实例的 `elapse / polarity / dispellable / copyable / shield`）。
- **只读、`lazy` 与 `preview` 约束**：`onPetAttr` 严禁任何状态写入和 `lazy` 回调；其他属性/变更管线中，涉及扣减、随机或写 `vars` 等副作用的操作必须放在 `changeAttr(..., lazy = () => ...)` 回调内，仅在真正结算且满足前置条件时求值。对可依据当前盘面静态预测的 `lazy` 条目，可额外声明只读的 `preview = (cur) => { ok: true, value, chance? } | { ok: true, min, max, chance? } | { ok: false }` 仅用于前端只读预览与预估伤害计算；`preview` 严禁产生副作用或调用随机函数，且正式结算永远只执行 `lazy`。
- **属性缓存与循环依赖破环**：
  - 属性计算上下文缓存当前已求值的计算属性，且对外只暴露「初始值」或「最终值」，绝不暴露只执行了部分 `modify` 的中间值。
  - 首次读取某属性时先计算初值并写入计算中状态（`Computing`），在 `modify` / `post` 推进过程中实时更新其当前值；若计算期间发生重入读取同一属性，直接返回该进行中当前值并标记本次依赖命中环路（不将带环结果固化写入 `Final` 缓存，防止先读顺序污染后续计算）；未命中环路的完整结果在全部阶段完成后一次性以 `Final` 写入缓存。纯初始值之间的无起点闭环视为规则错误。
  - 任何可被属性读取的战斗状态（精灵状态、战场参数、当前行动上下文）发生变化时，整份属性缓存立即失效。界面展示或日志查询必须使用独立只读上下文，不得污染正式缓存或改变首次读取顺序。
- **计算期局部效果**：精灵携带的技能（`onSkillAttr(this, ...)`）以及尚未获得的候选印记（`onBuffChange(this, attach, before, ...)`）在计算自身属性或层数上限时作为局部效果临时参与，与全局已加载效果统一按优先级排序，仅作用于当前对象且计算结束后立即退出。

---

## 6. 伤害结算管线（`onDamageAttr`）

- 所有渠道伤害（`attack`、`fixed`、`percent`、`pure`、`buff`、`recoil`、`reflect`）统一按 9 阶段顺序结算：`calculate` → `split` → `immune` → `nullify` → `absorb` → `shield` → `survive` → `apply` → `after`（各阶段操作符约束与通道语义见 [damage-dsl.md](damage-dsl.md)；反弹与平分统一由 `dealHurt` 表达：`stage = absorb / shield` 允许 `dealHurt(..., reflect)`，`stage = split` 允许 `dealHurt(..., split = 1)`）。
- `dealHurt` 支持命名参数 `nonLethal: i32 = 0`（透传至 `eventDamage.nonLethal`）与 `typeRate: i32`（`attack` 通道显式透传属性克制百分比，其他通道默认 `100`，写入 `eventDamage.typeRate`），当 `nonLethal > 0` 且受击方当前体力 `> 0` 时，在 `survive` 阶段末尾将伤害钳制至 `max(curHp - 1, 0)` 保底留 1 点体力。当 `eventDamage.ignoreShield > 0` 且受击方持有任一 `shield > 0` 的存活印记时，自动置 `eventDamage.piercedShield = 1`（`calculate` 及只读伤害预览阶段均可用）。
- `calculate` 结束后固化 `eventDamage.rawDamage`；`shield` 阶段结束后固化护盾累计抵扣量 `eventDamage.shieldBlocked`；`survive` 结束后固化 `eventDamage.damage`；`apply` 阶段由 `system:301` 执行 `self.hp -= eventDamage.damage`，走完整 `onStateChange(hp, sub)` 链路。
- 归属于本次伤害的实际掉血按 `max(max(before, 0) - max(after, 0), 0)` 计算，仅取 `system:301` 发起的那一次体力变化结果（不混入嵌套治疗或额外扣血），并连同 `blocked` 与 `shieldBlocked` 写入 `HurtEvent` 及 `currentTurnRecord`（`damage` / `attackDamage`）。随后若实际掉血 `> 0` 或拦截抵挡量 `blocked > 0`（如护盾全额抵挡）且对局未结束，固化 `eventDamage.actualDamage` 并触发 `stage = after`（支持 `direction = dealt | taken` 与 `target = this | self | oppo | selfTeam | oppoTeam | any`；该阶段禁止 `changeAttr`，允许触发额外状态变更、施加印记或 `dealHurt`）。

### Legacy individual value (旧个体值)

Battle setup optionally accepts `potential: 0–31` for a pet, independently of the six modern `iv` entries (each 0–120). The original AS3 `PetInfo.readPetInfo` reads the legacy scalar and six potential/stat fields separately from the wire format; the legacy value is **not** derived from or added to modern IVs. `self.init.potential` is read-only in effect code. Missing legacy values (including existing replay v1 inputs) deliberately resolve to 0 for backward compatibility, not to an inferred official value; set an actual known value for parity experiments. The setup editor exposes this independent field, and replay serialization preserves supplied values while leaving older absent fields valid. Input is clamped to 0–31 according to the documented original game range.
