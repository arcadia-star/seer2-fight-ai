# 伤害系统 DSL 设计规范（草案）

> 目标：在**不新增函数、不新增 `AttrOp`、不新增独立拦截事件**的前提下，将现有伤害算值与旧 `#onChangeHurt`（护盾/吸收/免疫/平分/锁血）彻底收敛为**唯一事件 `#onDamageAttr(target, *, direction = dealt, channel = any, stage = calculate)` + 唯一函数 `changeAttr` + 唯一枚举 `AttrOp`**，全编辑器统一采用 `位置必填 + key = value 默认命名参数` 语法，同时把结算期上下文 `eventDamage` 与落定事件记录 `hurtEvent` 清晰解耦。
>
> 本文为纯设计文档，尚未修改任何编辑器代码与 `demo.json` 配置。

---

## 1. 架构总览

一次技能行动或外部扣血，底层统一为 **“四层结构 + 单伤害七阶段管线 + FIFO 伤害队列”**：

```
SkillAction（一次技能出手，对应 #onSkillDefault + TurnRecord）
 └── DamageBatch（一段命中；单体技能 = 1 个 Batch，N 段连击 = N 个 Batch）
      ├── DamageItem [attack]  ──▶ #onDamageAttr (calculate → split → immune → nullify → absorb → shield → survive) ──▶ 扣血 ──▶ 记录 HurtEvent
      ├── DamageItem [fixed]   ──▶ #onDamageAttr (calculate → split → immune → nullify → absorb → shield → survive) ──▶ 扣血 ──▶ 记录 HurtEvent
      ├── DamageItem [percent] ──▶ #onDamageAttr (calculate → split → immune → nullify → absorb → shield → survive) ──▶ 扣血 ──▶ 记录 HurtEvent
      └── DamageItem [pure]    ──▶ #onDamageAttr (calculate → split → immune → nullify → absorb → shield → survive) ──▶ 扣血 ──▶ 记录 HurtEvent

派生伤害（平分 / 反弹 / 自损 / 回合末印记）不递归调用，全部打包为新的 DamageBatch 推入 DamageQueue 顺序结算。
```

### 核心设计原则

1. **极致收敛：1 个事件 + 1 个函数 + 1 套 `AttrOp` + 1 套命名参数风格**
   - 核心事件：`#onDamageAttr(target, *, direction = dealt, channel = any, stage = calculate)`，与 `#onPetAttr / #onSkillAttr / #onBuffAttr` 共享同一套第 1 参数 `this | self | oppo`，命名参数统一用 `=`（与 `attachBuff`、`changeAttr` 完全一致），彻底替代旧 `#onChangeHurt` 与 `hurtEvent.value` 写入。
   - 登记函数：`changeAttr`（合并原 `changeAttr / With / Lazy / LazyWith`）。
   - 操作枚举：复用全编辑器唯一的 `AttrOp`（`add | sub | set | mul | nlt | ngt | final | addPct | subPct`），不造 `DamageAttrOp`，不新增属性名。
2. **上下文分离：结算期 `eventDamage` vs 落定记录 `hurtEvent`**
   - 对齐现有 `#onSkillAttr`（`eventSkill`）、`#onBuffAttr`（`eventBuff`）命名体系；
   - `#onDamageAttr` 读取只读结算上下文 `eventDamage`；结算完成后生成精简的 `HurtEvent` 写入 `arena.eventRecords`（不再保留 `#onAfterHurt` 事件）。
3. **Read / Write 与 无参 / `(cur)` 正交解耦**
   - `value = ...` 永远只读（选招面板直接预估，禁止写状态与 `rand*`）；
   - `lazy = ...` 永远可写（实战提交时扣费/抽随机，返回 `AttrResult`）；
   - `() =>` 不依赖当前值（同桶自由聚合）；`(cur) =>` 读取当前中间值（归属到对应 `AttrOp` 桶内，在该桶无参项算完后串行执行）。
4. **穿透与防循环下沉到引擎**：词条不再手写 `ignoreShield == 0 && type != hurtType:4` 或 `reflected == 0`。

---

## 2. 伤害分类模型（主体 × 方向 × 通道 × 穿透层级）

废除与现有体系重叠的 `hurtType:1..5`，统一用 **通道（`channel`）+ 细分类别（`hurtCategory`）+ 只读标志（flags）** 描述一次伤害。

### 2.1 Hook 参数一览：`#onDamageAttr(target, *, direction = dealt, channel = any, stage = calculate)`

| 参数 | 是否必填 | 枚举值 | 默认值 | 编辑器约束与说明 |
| :--- | :---: | :--- | :---: | :--- |
| `target` | 位置必填 | `this \| self \| oppo` | — | 技能词条用 `this`；印记/特性/天气用 `self \| oppo` |
| `direction` | 命名可选 | `dealt`（造成） \| `taken`（受到） | `dealt` | `target == this` 时仅允许 `dealt`；`dealt` 默认排除自损（`targetPid != sourcePid`） |
| `channel` | 命名可选 | `attack \| fixed \| percent \| pure \| buff \| recoil \| reflect \| any` | `any` | `target == this` 且 `stage == calculate` 时须显式指定 `attack / fixed / percent / pure`，禁止落回 `any` 防止重复累加 |
| `stage` | 命名可选 | `calculate \| split \| immune \| nullify \| absorb \| shield \| survive` | `calculate` | `target == this` 时仅开放 `calculate / split / survive` |

### 2.2 伤害通道（`DamageChannel`）

| 通道 | 中文名 | 初值 `base` | 同一段内多词条合并 | 对应默认 `hurtCategory` |
| :--- | :--- | :--- | :--- | :--- |
| `attack` | 攻击伤害（物攻/特攻/必杀/属性） | 攻防公式算出的 `base` | 修改同一份 `base` | `1 物理` / `2 特殊` / `3 必杀` / `11 属性` |
| `fixed` | 固定伤害 | `0` | 累加为 1 次附加固伤 | `21 固定` |
| `percent` | 百分比伤害 | `0` | 累加为 1 次附加百分比伤 | `22 百分比` |
| `pure` | 真实伤害 | `0` | 累加为 1 次附加真伤 | `23 真实` |
| `buff` | 印记伤害（印记/不良/中毒/回合末） | 由 `dealHurt` 传入 | 每次调用独立 1 项 | `26 印记` / `24 不良` / `22 百分比` |
| `recoil` | 自损伤害 | 由 `dealRecoil` 传入 | 每次调用独立 1 项 | `25 自损` |
| `reflect` | 反弹伤害 | 由 `dealHurt(..., reflect)` 传入 | 每次调用独立 1 项 | `21 固定`（带 `reflected = 1`） |
| `any` | 所有伤害（通配，仅用于修正/拦截，不造新伤害） | — | — | — |

> - **`split` 不作为独立通道**：平分派生出的伤害保留原 `channel` 和 `category`（对方身上的“物攻护盾”仍能正常挡住平分过来的物攻伤害），仅打上只读标志 `eventDamage.split = 1`，自动跳过二次 `calculate`、二次平分与二次反弹。
> - **保留 `percent` 通道**：支持「免疫百分比伤害」「百分比伤害减半」：
>   - 仅免疫技能附加百分比伤：`#onDamageAttr(self, direction = taken, channel = percent, stage = immune)`；
>   - 免疫一切百分比伤（含技能附加 + 回合末百分比印记）：`#onDamageAttr(self, direction = taken, stage = immune)` 并判断 `eventDamage.channel == percent || eventDamage.category == hurtCategory:22`。

### 2.3 内置穿透与防循环矩阵

以下规则由引擎自动执行，词条代码**无需重复判断**：

| 通道 | `calculate`（`channel = any` 时） | `split` (平分) | `immune` (机制免疫) | `nullify / absorb / shield` (盾类防御) | `survive` (锁血) | 允许被反弹 | 允许被平分 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `attack` | 命中 | 命中 | 命中 | 命中（`ignoreShield` 跳过） | 命中 | 是 | 是 |
| `fixed` | 命中 | 命中 | 命中 | 命中（`ignoreShield` 跳过） | 命中 | 否 | 是 |
| `percent` | 命中 | 命中 | 命中 | 命中（`ignoreShield` 跳过） | 命中 | 否 | 是 |
| `pure` | **跳过** *(需显式 `channel = pure`)* | **跳过** | **跳过** *(需显式 `channel = pure`)* | **跳过** *(真实伤害穿盾穿吸收)* | 命中 | 否 | 否 |
| `buff` | **跳过** *(需显式 `channel = buff`)* | **跳过** | 命中 | **跳过** *(印记伤害不吃抵挡/吸收/护盾)* | 命中 | 否 | 否 |
| `recoil` | **跳过** *(需显式 `channel = recoil`)* | **跳过** | **跳过** *(需显式 `channel = recoil`)* | **跳过** | 命中 | **否** | **否** |
| `reflect` | **跳过** *(需显式 `channel = reflect`)* | **跳过** | **跳过** *(需显式 `channel = reflect`)* | 命中（`ignoreShield` 跳过） | 命中 | **否** | **否** |

> 附：`eventDamage.split == 1` 的平分派生伤害自动跳过 `calculate` 与 `split` 阶段，直接按原通道进入目标自身的防御拦截阶段（`immune → survive`），且不可再反弹。

---

## 3. 核心语法与上下文契约（TypeScript）

### 3.1 唯一登记函数 `changeAttr`（全编辑器所有 `*Attr` 事件共用）

```ts
export type AttrOp = 'add' | 'sub' | 'set' | 'mul' | 'nlt' | 'ngt' | 'final' | 'addPct' | 'subPct';

export type AttrResult =
  | { ok: true; value: i32 }
  | { ok: false; reason?: string };

export type AttrValueFn = (() => i32) | ((cur: i32) => i32);
export type AttrLazyFn = (() => AttrResult) | ((cur: i32) => AttrResult);
export type AttrCondition = (() => boolean) | ((cur: i32) => boolean);

// 规则：
// 1. amount / value / lazy 三选一，必须且只能提供一个；
// 2. 命名参数统一使用 `=`（与 attachBuff、#onDamageAttr 一致），顺序任意；
// 3. 在 #onDamageAttr 的拦截阶段（stage != calculate）仅允许使用削减/拦截类 op：sub / subPct / final / ngt。
declare function changeAttr(
  op: AttrOp,
  amount?: i32,
  *,
  value?: AttrValueFn,
  lazy?: AttrLazyFn,
  condition?: AttrCondition,
  description?: string,
): void;
```

### 3.2 上下文分离：`eventDamage`（结算期）vs `hurtEvent`（落定记录）

| Hook | 可用上下文变量 | 类型 | 用途 |
| :--- | :--- | :--- | :--- |
| `#onSkillAttr` | `eventSkill` | `EventSkillContext` | 待查询技能的只读上下文 |
| `#onBuffChange` | `eventBuff` | `EventBuffContext` | 印记上限、免疫、施加修正与生命周期上下文（彻底取代旧 `buffEvent` 与 `onBuffAttr`） |
| `#onStateChange` | `eventStateChange` | `EventStateChangeContext` | 待变更精灵状态的只读上下文（含 `before`、`sideEffect`；来源统一由 `arena.sourceStack` 与 `isFromSystem(systemId)` 判定） |
| `#onDamageAttr` | **`eventDamage`** | `EventDamageContext` | 本次正在结算的伤害只读上下文（全 7 阶段可用） |
| `arena.eventRecords` | *(记录元素)* | `HurtEvent` | 伤害落定后的纯历史事件记录（不再提供 `#onAfterHurt`） |

```ts
export type DamageTarget = 'this' | 'self' | 'oppo';
export type DamageDirection = 'dealt' | 'taken';

export type DamageChannel =
  | 'attack'
  | 'fixed'
  | 'percent'
  | 'pure'
  | 'buff'
  | 'recoil'
  | 'reflect';

export type DamageAttrChannel = DamageChannel | 'any';

export type DamageStage =
  | 'calculate' // 数值计算（默认）
  | 'split'     // 伤害平分
  | 'immune'    // 机制免疫（不被无视护盾穿透）
  | 'nullify'   // 全额抵挡（可被无视护盾/真实伤害穿透）
  | 'absorb'    // 吸收转化（可被穿透）
  | 'shield'    // 护盾抵扣（可被穿透）
  | 'survive';  // 锁血保命（排在护盾后，不被穿透）

// 结算期只读上下文：仅 #onDamageAttr 可用
export interface EventDamageContext {
  readonly sourcePid: i32;         // 伤害来源精灵 pid（无来源为 0）
  readonly targetPid: i32;         // 实际受击精灵 pid
  readonly sourceBuffId?: i32;     // 直接来源印记 ID（仅 buff 通道）
  readonly channel: DamageChannel; // 伤害通道
  readonly category: i32;          // 细分类别（hurtCategory:*）
  readonly petTypes?: i32[];       // 伤害属性（attack 通道取技能属性）
  readonly critical: i32;          // 是否暴击（0 / 1）
  readonly ignoreShield: i32;      // 是否无视护盾（0 / 1）
  readonly reflected: i32;         // 是否为反弹伤害（0 / 1）
  readonly split: i32;             // 是否为平分派生伤害（0 / 1）
  readonly baseDamage: i32;        // 初始基值（attack 为攻防公式值，fixed / percent / pure 为 0）
  readonly rawDamage: i32;         // calculate 阶段算完的理论伤害（拦截阶段可读；calculate 中为 0）
}

// 落定后的精简历史事件记录：仅写入 arena.eventRecords，全只读
export interface HurtEvent {
  readonly targetPid: i32;
  readonly sourcePid: i32;
  readonly sourceBuffId?: i32;
  readonly channel: DamageChannel;
  readonly category: i32;
  readonly petTypes?: i32[];
  readonly critical?: i32;
  readonly damage: i32;            // 实际掉血量
  readonly blocked: i32;           // 拦截阶段总计抵挡/吸收的伤害量
}

// 行动记录口径（用于 #onSkillDefault）
export interface TurnRecord {
  // ...保留原有字段
  readonly attackDamage: i32; // 本轮次攻击伤害通道的实际掉血（-1 未判定）
  readonly damage: i32;       // 本轮次全部通道合计的实际掉血（-1 未判定）
}

// 统一派生伤害入队函数（均推入 DamageQueue，不递归）
declare function dealHurt(
  source: Pet,
  target: Pet,
  amount: i32,
  channel: 'attack' | 'buff' | 'fixed' | 'percent' | 'pure' | 'recoil' | 'reflect',
  opts?: {
    category?: i32;      // 可选，例如回合末百分比扣血传 hurtCategory:22
    critical?: i32;      // 本次伤害暴击判定（>= 1 暴击，默认 0）
    ignoreShield?: i32;  // 是否无视护盾（1 无视，默认 0）
    sideEffect?: i32;    // 是否为自身技能明确标记的负作用（1 是，默认 0）
    nonLethal?: i32;     // 是否不致死（1 时保底留 1 点体力，默认 0）
    split?: i32;         // 是否为平分派生伤害（1 时继承当前伤害属性并入队结算，仅 stage = split）
  }
): i32;

// 扩展函数（封装 dealHurt($target, $target, $amount, recoil)）
declare function dealRecoil(target: Pet, amount: i32): void;   // channel = 'recoil', category = hurtCategory:25
```

---

## 4. 求值规则详解

### 4.1 回调 2 × 2 正交矩阵（Read/Write × 无参/读 `cur`）

| | **不依赖当前值（无参 `()`，同桶可聚合）** | **依赖当前中间值（单参 `(cur)`，本桶串行加工）** |
| :--- | :--- | :--- |
| **只读 Read（面板直接预估，禁止写状态与 `rand*`）** | `changeAttr(op, 100)`<br>`changeAttr(op, value = () => ...)` | `changeAttr(op, value = (cur) => ...)` |
| **写入 Write（实战提交扣费/随机，返回 `AttrResult`）** | `changeAttr(op, lazy = () => ...)` | `changeAttr(op, lazy = (cur) => ...)` |

**语义铁律（绝不分裂）**：无论是否接收 `(cur)`，**返回值永远遵守 `op` 自身语义**：
- `add / sub`：返回增量 / 减量；
- `addPct / subPct`：返回百分比点数；
- `mul`：返回倍率；
- `set / final`：返回操作后的新值；
- `nlt / ngt`：返回下限 / 上限值。

`condition` 同样支持 `() => boolean` 或 `(cur) => boolean`（如 `condition = (cur) => cur < $N`）。

### 4.2 `stage = calculate` 的 7 桶自动分组

引擎收集所有 `calculate` 阶段的修改项后，**无视登记顺序**，按以下 7 个桶依次结算：

1. **桶 1 初值区**（`set`；以及 `fixed / percent / pure` 通道中**仅 `direction == dealt`** 的 `add`）：
   - `set` 前置覆写基础值 `base`；
   - 对 `fixed / percent / pure` 通道，初值为 `0`，**只有 `direction == dealt`（造成方）的 `add` 在此桶累加基础池 $V_1$**。
   - **防凭空造伤硬规则**：若附加通道造成方产出 $V_1 \le 0$，表示本次技能未产生该类附加伤害，**直接跳过整个通道**（不执行 `direction == taken` 守方修正、不进拦截、不扣血），彻底避免守方“受到固伤 +20 点”在对手没打固伤时凭空造伤。
2. **桶 2 攻方百分比区**（`direction == dealt` 的 `addPct / subPct`，**桶内加算**）：
   $$M_{\text{atk}} = \max\!\left(0,\; 1 + \frac{\sum \text{addPct}_{\text{dealt}} - \sum \text{subPct}_{\text{dealt}}}{100}\right)$$
3. **桶 3 守方百分比区**（`direction == taken` 的 `addPct / subPct`）：
   - 易伤（`addPct`）桶内加算：$M_{\text{vuln}} = 1 + \frac{\sum \text{addPct}_{\text{taken}}}{100}$
   - 减伤（`subPct`）桶内**累乘**：$M_{\text{red}} = \prod \max\!\left(0,\; 1 - \frac{\text{subPct}_{\text{taken}}}{100}\right)$（永不叠加成 100% 白嫖免疫）
   - 若需要无视对手减伤，可通过对应效果条件或后续扩展标记跳过 `subPct_taken`。
   $$V_3 = V_1 \times M_{\text{atk}} \times M_{\text{vuln}} \times M_{\text{red}}$$
4. **桶 4 独立倍率区**（`mul`，桶内累乘）：
   $$V_4 = V_3 \times \prod \text{mul}$$
5. **桶 5 最终点数区**（非附加通道的全部 `add / sub`，以及附加通道中 `direction == taken` 的 `add / sub`，桶内加算，不吃百分比）：
   $$V_5 = \max(0,\; V_4 + \sum \text{add} - \sum \text{sub})$$
6. **桶 6 终值覆写 / 加工区**（`final`）：按来源顺序覆写/加工，得到 $V_6$。
7. **桶 7 上下限区**（`nlt` 取最大，`ngt` 取最小，最终 clamp $\ge 0$）：
   $$\text{rawDamage} = \max\Big(0,\; \min\big(\max(V_6, \max \text{nlt}),\; \min \text{ngt}\big)\Big)$$

### 4.3 拦截 6 阶段（`stage != calculate`）执行与校验规则

`calculate` 算完得到 `rawDamage`（置 `cur = rawDamage`）后，按以下固定顺序依次进入 6 个拦截阶段：

| 顺序 | `stage` | UI 中文名 | 允许 `AttrOp` | 专属允许的派生函数 |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `split` | 伤害平分 | `sub / subPct` | `dealHurt(..., split = 1)`（仅 `lazy`） |
| 2 | `immune` | 机制免疫（不被无视护盾穿透） | `final` | — |
| 3 | `nullify` | 全额抵挡（可被穿透） | `final` | — |
| 4 | `absorb` | 吸收转化（可被穿透） | `final / sub / subPct` | `dealHurt(..., reflect)`（仅 `lazy`） |
| 5 | `shield` | 护盾抵扣（可被穿透） | `sub / subPct / final` | `dealHurt(..., reflect)`（仅 `lazy`） |
| 6 | `survive` | 锁血保命（不被穿透） | `ngt` | — |

**拦截阶段 3 条安全约束**：
1. **只能往小拦**：每项结算结果自动 clamp 到 `[0, cur]`，绝对不会出现越挡伤害越高的情况；
2. **归零短路**：任一项把 `cur` 降为 `0`，立即结束后续拦截阶段并跳过扣血（记 `blocked = rawDamage`）；
3. **多护盾默认消耗顺序**：同在 `shield` 阶段时，专项盾（限定物攻/特攻/属性） → 限时盾（剩余回合短优先） → 常驻通用盾（按挂载先后）。

### 4.4 同桶 / 同阶段内的确定性排序与预扣账本

任意一个桶或阶段内部遵守统一的 2 步规则：
1. 先结算所有**无参项**（静态数值与 `() =>`），聚合完毕并更新 `cur`；
2. 再按固定来源顺序依次结算所有**单参项**（`(cur) =>`），每项算完立刻更新 `cur` 再喂给下一项。

固定来源兜底顺序：
1. 当前技能自身效果（`this`）
2. 精灵特性 / 纹章
3. 天气 / 系统效果
4. 场上印记（按挂载先后顺序，先挂先算）

预估阶段对同类资源（HP / 怒气 / 印记数量）维护**虚拟预扣账本**，保证多个 `lazy` 抢同一资源时，预估结果与实战 100% 一致。

---

## 5. 配套元规则：`#onPetAttr`

延续现有 `#onPetAttr(this, ignoreOppoShield)` 风格，不引入新语法：

| 属性名 | 写法 | 效果 |
| :--- | :--- | :--- |
| `ignoreOppoShield` | `changeAttr(set, 1)` | 本次技能打上 `eventDamage.ignoreShield = 1`，自动穿透 `nullify / absorb / shield` |

---

## 6. 实战写法全集（27 个真实场景）

### 6.1 常规增减伤、动态值与消耗类增伤（`direction` 默认 `dealt`，`stage` 默认 `calculate`）

```js
// 1. 静态值：自身对他人造成物攻伤害增加 N%（direction 默认 dealt，已自动排除自损）
#onDamageAttr(self, channel = attack)
if (eventDamage.category == hurtCategory:1) {
    changeAttr(addPct, $N);
}

// 2. 条件增伤：对手体力小于 A/B 时，造成伤害增加 N%
#onDamageAttr(this, channel = attack)
changeAttr(addPct, $N, condition = () => oppo.hp < oppo.mhp * $A / $B, description = "对手体力低于A/B");

// 3. 无参只读动态值：每损失 1% 体力，增伤 1%
#onDamageAttr(this, channel = attack)
changeAttr(addPct, value = () => (self.mhp - self.hp) * 100 / self.mhp);

// 4. 消耗类增伤（Write / Lazy）：体力大于 100 时消耗 10 点体力，增伤 10%
//    选招面板展示条件与文案，实战才真正扣血
#onDamageAttr(this, channel = attack)
changeAttr(
    addPct,
    lazy = () => {
        self.hp -= 10;
        return { ok: true, value: 10 };
    },
    condition = () => self.hp > 100,
    description = "自身体力高于100",
);
```

### 6.2 附加固定 / 百分比 / 真实伤害（分通道自动聚合）

```js
// 5. 附加固定伤害：对手具有 X 印记时附加 N 点固伤（direction=dealt 的 add 进初值池累加）
#onDamageAttr(this, channel = fixed)
changeAttr(add, $N, condition = () => oppo.buff($X).count > 0);

// 6. 附加百分比伤害：附加对手最大体力 A/B，最多 C 点（走独立 percent 通道）
#onDamageAttr(this, channel = percent)
changeAttr(add, value = () => min(oppo.mhp * $A / $B, $C));

// 7. 附加真实伤害：消耗 X 印记，每层附加 N 点真实伤害（走独立 pure 通道，自动穿盾）
#onDamageAttr(this, channel = pure)
changeAttr(add, lazy = () => {
    const n = self.consumeBuff($X);
    return n > 0 ? { ok: true, value: n * $N } : { ok: false, reason: "无可用印记" };
});
```

### 6.3 复杂中间值加工（Read/Write `(cur)`）、覆写与上下限

```js
// 8. 软上限（只读 Read + 读 cur）：单次攻击伤害超过 300 的部分减免 50%
#onDamageAttr(self, direction = taken, channel = attack)
changeAttr(sub, value = (cur) => max(cur - 300, 0) / 2);
// 也可归入 final 桶返回新值：
// changeAttr(final, value = (cur) => cur > 300 ? 300 + (cur - 300) / 2 : cur);

// 9. 读 cur + 写入（Write / Lazy）：当前伤害超过 200 时，消耗 1 层印记使超出部分减半
#onDamageAttr(self, direction = taken, channel = attack)
changeAttr(
    sub,
    lazy = (cur) => {
        if (self.consumeBuff(buff.id, count = 1) <= 0) return { ok: false, reason: "层数不足" };
        return { ok: true, value: (cur - 200) / 2 };
    },
    condition = (cur) => cur > 200,
    description = "伤害超过200点",
);

// 10. 硬上限：自身受到攻击伤害不超过 N 点
#onDamageAttr(self, direction = taken, channel = attack)
changeAttr(ngt, $N);

// 11. 覆写：造成等于对手体重的伤害
#onDamageAttr(this, channel = attack)
changeAttr(final, value = () => oppo.weight);
```

### 6.4 免疫、抵挡、吸收、护盾、平分、锁血（`channel` 默认 `any`，极简书写）

```js
// 12a. 免疫技能附加百分比伤害（一行搞定，且不受 ignoreShield 穿透）
#onDamageAttr(self, direction = taken, channel = percent, stage = immune)
changeAttr(final, 0);

// 12b. 免疫所有百分比伤害（同时拦住技能 percent 与回合末 hurtCategory:22 的百分比印记）
#onDamageAttr(self, direction = taken, stage = immune)
if (eventDamage.channel == percent || eventDamage.category == hurtCategory:22) {
    changeAttr(final, 0);
}

// 13. 免疫所有常规伤害（不含真实伤害与自损；若连真实伤害也免疫，另加一条 channel = pure 即可，杜绝误免疫）
#onDamageAttr(self, direction = taken, stage = immune)
changeAttr(final, 0);

// 14. 抵挡特攻伤害（盾类，自动跳过真实伤害与 ignoreShield，无需手写样板）
#onDamageAttr(self, direction = taken, stage = nullify)
if (eventDamage.category == hurtCategory:2) {
    changeAttr(final, 0);
}

// 15. 抵挡小于 N 点的伤害（条件回调直接拿到当前剩余伤害 cur，支持 UI 预估）
#onDamageAttr(self, direction = taken, stage = nullify)
changeAttr(final, 0, condition = (cur) => cur < $N, description = "伤害小于N点");

// 16. 消耗 1 层印记抵挡本次攻击伤害
#onDamageAttr(self, direction = taken, channel = attack, stage = nullify)
changeAttr(final, lazy = () => {
    return self.consumeBuff(buff.id, count = 1) > 0
        ? { ok: true, value: 0 }
        : { ok: false, reason: "层数不足" };
});

// 17. 吸收并转化伤害 N/M 为体力，最多 L 点
#onDamageAttr(self, direction = taken, stage = absorb)
changeAttr(final, lazy = (cur) => {
    self.hp += min(cur * $N / $M, $L);
    return { ok: true, value: 0 };
});

// 18. 点数护盾 / 弹性脂肪（仅物攻）：对比旧 onChangeHurt 省掉 3 层样板判断
#onDamageAttr(self, direction = taken, stage = shield)
if (eventDamage.category == hurtCategory:1) {
    changeAttr(sub, lazy = (cur) => {
        const amount = min(cur, max(buff.count, 0));
        if (amount <= 0) return { ok: false };
        const n = self.consumeBuff(buff.id, count = amount);
        return n > 0 ? { ok: true, value: n } : { ok: false };
    });
}

// 19. 阿布之怨：按实际抵挡量消耗怒气（每 1 点怒气抵挡 A 点伤害）
#onDamageAttr(self, direction = taken, stage = shield)
if ($A > 0) {
    changeAttr(sub, lazy = (cur) => {
        const anger = min(max(self.anger, 0), cur / $A);
        if (anger <= 0) return { ok: false };
        self.anger -= anger;
        return { ok: true, value: anger * $A };
    });
}

// 20. 造成伤害由双方平分（direction 默认 dealt，channel 默认 any；派生伤害保留原通道并打 split=1 防循环）
#onDamageAttr(self, stage = split)
changeAttr(sub, lazy = (cur) => {
    const half = cur / 2;
    if (half <= 0) return { ok: false };
    dealHurt(self, self, half, eventDamage.channel, split = 1);
    return { ok: true, value: half };
});

// 21. 抵挡并反弹物攻伤害的 N%（引擎已保证 reflected 伤害不触发二次反弹）
#onDamageAttr(self, direction = taken, stage = shield)
if (eventDamage.category == hurtCategory:1 && eventDamage.sourcePid > 0) {
    changeAttr(sub, lazy = (cur) => {
        const n = cur * $N / 100;
        if (n <= 0) return { ok: false };
        dealHurt(self, oppo, n, reflect);
        return { ok: true, value: n };
    });
}

// 22a. 持续锁血：本回合受到致死打击保留 N 点体力（排在所有护盾之后，且真实伤害无法穿透）
#onDamageAttr(self, direction = taken, stage = survive)
changeAttr(ngt, value = () => max(self.hp - $N, 0), condition = () => self.hp > $N);

// 22b. 一次性锁血：致死时消耗 1 层印记保留 N 点体力（只有真的会致死才扣层数）
#onDamageAttr(self, direction = taken, stage = survive)
changeAttr(
    ngt,
    lazy = () => {
        if (self.consumeBuff(buff.id, count = 1) <= 0) return { ok: false, reason: "层数不足" };
        return { ok: true, value: max(self.hp - $N, 0) };
    },
    condition = (cur) => self.hp > $N && cur >= self.hp - $N + 1,
    description = "致死时消耗1层保留N点体力",
);

// 23. 手下留情（direction 默认 dealt，channel 默认 any，只写 stage = survive）
#onDamageAttr(this, stage = survive)
changeAttr(ngt, value = () => max(oppo.hp - $N, 0), condition = () => oppo.hp > $N);
```

### 6.5 印记伤害与整次行动后置响应（`#onRoundEnd` / `#onSkillDefault`）

```js
// 24. 回合末百分比印记伤害（如中毒/寄生：显式标明 hurtCategory:22，可被“免疫百分比伤害”拦截）
#onRoundEnd
dealHurt(self, self, self.mhp * $N / $M, buff, hurtCategory:22);

// 25. 蜂纹：仅提高中毒印记（buff:01003）造成的伤害（不再需要手写 damage > 0 防凭空造伤）
#onDamageAttr(self, direction = taken, channel = buff)
changeAttr(add, value = () => min(buff.count, $B) * $A, condition = () => eventDamage.sourceBuffId == buff:01003);

// 26. 整次技能命中后的常规受击效果（挂在 #onSkillDefault，天然只触发 1 次，不被附加伤害刷次数）
#onSkillDefault(oppo, hit)
const record = arena.currentTurnRecord;
if (record != null && record.enemyPid == self.pid && record.damage > 0) {
    self.attachBuff(buff:01001, count = 1);
}

// 27. 承受造成伤害 N/M 的自损伤害（使用 dealRecoil，默认不可反弹、不可平分、无视护盾）
#onSkillDefault(self, hit)
const record = arena.currentTurnRecord;
if (record != null && record.movePid == self.pid && record.attackDamage > 0) {
    dealRecoil(self, min(record.attackDamage * $N / $M, self.mhp));
}
```

---

## 7. 一次复杂对战的完整数值走查

假设 **A**（攻方）对 **B**（守方，当前 `HP = 150`）释放一个物攻大招：
- **A 的效果**：
  - 技能基础物理伤害 `base = 240`
  - 特性：物攻增伤 `+50%`（`#onDamageAttr(self, channel = attack)`）
  - 技能附带：附加 `60` 点固伤（`fixed`）+ 附加对手最大体力 `10%`（假设 `50` 点，`percent`）+ 附加 `40` 点真实伤害（`pure`）
- **B 的效果**：
  - 印记 1：受到伤害 `-30%`（`#onDamageAttr(self, direction = taken, channel = attack)`）
  - 印记 2：受到物攻 `-20%`（`#onDamageAttr(self, direction = taken, channel = attack)`）
  - 特性：单次攻击超过 `200` 的部分减半（`#onDamageAttr(self, direction = taken, channel = attack)` `changeAttr(sub, value = (cur) => max(cur - 200, 0) / 2)`）
  - 印记 3：免疫百分比伤害（`#onDamageAttr(self, direction = taken, channel = percent, stage = immune)` `changeAttr(final, 0)`）
  - 印记 4：`100` 点通用护盾（`#onDamageAttr(self, direction = taken, stage = shield)`）
  - 印记 5：一次性锁血，受到致死打击消耗 1 层保留 `1` 点体力（`#onDamageAttr(self, direction = taken, stage = survive)`）
  - 印记 6：每次受击获得 1 层怒意（`#onSkillDefault(oppo, hit)`）

**引擎逐步结算结果（100% 确定性）**：

1. **通道 1：`attack`（物理攻击）**
   - `stage = calculate`：
     - 攻方桶（`direction == dealt`）：$240 \times (1 + 50\%) = 360$
     - 守方减伤桶（`direction == taken`，累乘）：$360 \times 0.7 \times 0.8 = 201.6 \rightarrow 201$
     - 最终点数桶 `sub` 单参项（超 200 减半）：减免 $(201 - 200) / 2 = 0$（整数除）或保留 `200`，得到 `rawDamage = 200`。
   - 拦截阶段：
     - `split / immune / nullify / absorb`：无命中，`cur = 200`
     - `shield`：100 点护盾消耗 100 点，`changeAttr(sub)` 扣掉 100（盾碎），`cur = 100`
     - `survive`：当前 HP 150，未致死，不消耗锁血
   - 扣血：`B.hp = 150 - 100 = 50`，写入 `arena.eventRecords`：`{ channel: attack, damage: 100, blocked: 100 }`。

2. **通道 2：`fixed`（附加固伤 60）**
   - `stage = calculate`：`rawDamage = 60`。
   - 拦截阶段：
     - 护盾已碎，`cur = 60`
     - `survive`：当前 HP 50，60 致死 $\rightarrow$ 消耗 1 层锁血，`ngt` 限制为 $50 - 1 = 49$，`cur = 49`
   - 扣血：`B.hp = 50 - 49 = 1`，写入 `arena.eventRecords`：`{ channel: fixed, damage: 49, blocked: 11 }`。

3. **通道 3：`percent`（附加百分比 50）**
   - `stage = calculate`：`rawDamage = 50`。
   - 拦截阶段：
     - `immune`：命中「免疫百分比伤害」，`final 0` 直接归零并短路，`cur = 0`。
   - 扣血：0，写入 `arena.eventRecords`：`{ channel: percent, damage: 0, blocked: 50 }`。

4. **通道 4：`pure`（附加真实伤害 40）**
   - `stage = calculate`：`rawDamage = 40`。
   - 拦截阶段：
     - 真实伤害自动跳过 `shield`；一次性锁血层数已耗尽，无法再保命，`cur = 40`。
   - 扣血：`B.hp = 1 - 40 → 0`（B 阵亡，附加真实伤害完成补刀），写入 `arena.eventRecords`：`{ channel: pure, damage: 1, blocked: 0 }`。

5. **批次结束：`#onSkillDefault`**
   - `TurnRecord` 汇总：`attackDamage = 100`，`damage = 150`（100 + 49 + 0 + 1）。
   - 印记 6（受击叠怒意）只触发 **1 次**（而不是 4 次）。

---

## 8. UI 选招预估与现有配置迁移说明（供后续落地参考）

### 8.1 UI 预估面板能力
- **`calculate` 阶段**：运行所有静态与 `value` 只读项 + 检查 `lazy` 的 `condition` + 虚拟预扣账本，产出**预估理论伤害**与按桶分组的**词条明细（含 `(cur)` 单参项实际差值）**。
- **拦截阶段（`split → survive`）**：对目标的 `{ hp, anger, buffs }` 建一份轻量只读快照跑模拟，面板可直接标出：**预计被免疫 / 预计被吸收 / 预计破盾 / 预计触发锁血 / 预计斩杀**。

### 8.2 现有配置迁移评估
- **全编辑器 `*Attr` 事件**：`changeAttrWith` / `changeAttrLazy` / `changeAttrLazyWith` 统一收口为 `changeAttr(op, ..., condition = ..., description = ...)`。
- **88 条现有 `onDamageAttr`**：
  1. 旧 `(this, attack)` → `(this, channel = attack)`，旧 `(selfDealt, attack)` → `(self, channel = attack)`，旧 `(selfTaken, attack)` → `(self, direction = taken, channel = attack)`；
  2. 上下文变量从 `hurtEvent` 迁为 `eventDamage`；
  3. 将旧配置中的 `attachFix` 迁为 `fixed`，其中按最大/当前体力比例计算的附加伤害改为 `percent`；
  4. 将「受到致死打击保留 N 点体力」「手下留情」加上 `stage = survive`；
  5. 清理 `direction = dealt` 中多余的 `targetPid != self.pid`（严格遵循 `reviewed: true` 人工确认保护规则）。
- **11 条现有 `onChangeHurt`**：全部一对一迁入 `#onDamageAttr(..., stage = split / immune / nullify / absorb / shield)`；迁移完毕后即可彻底移除 `#onChangeHurt`、`#onAfterHurt`、`#onPetDamage`、`#onPetDamageEnd`、`hurtType` 和 `LEGACY_HURT_EVENT_FIELDS`。

---

## 9. 印记与状态事件收口及全编辑器 Hook 极致精简（26 → 11）

### 9.1 印记生命周期收口：`#onBuff(target, when, *, reason = any)`

合并原先分散的 `#onBuffStart`（4 处）、`#onBuffDisappear`（7 处）与 `#onChangeBuff`（1 处）。事前拦截与改值已由 `#onBuffAttr` / `#onBuffChangeAttr` 的声明式 `changeAttr` 承担，`#onBuff` 专注事后生命周期响应，上下文统一复用只读 `eventBuff`（彻底废除 `buffEvent`）：

| 参数 | 是否必填 | 枚举值 | 默认值 | 说明 |
| :--- | :---: | :--- | :---: | :--- |
| `target` | 位置必填 | `this \| self \| oppo` | — | `this` 监听当前来源印记；`self / oppo` 监听对应精灵的任意印记 |
| `when` | 位置必填 | `start \| change \| end` | — | `start` 首次获得；`change` 获得或层数/回合变化后（首次获得时 `beforeCount = 0`）；`end` 消失时 |
| `reason` | 命名可选 | `round \| count \| remove \| any` | `any` | 过滤原因：回合到期、数量耗尽、主动移除或任意原因 |

```ts
// 扩展只读 EventBuffContext（同时服务 #onBuffAttr / #onBuffChangeAttr / #onBuff）
export interface EventBuffContext {
  readonly id: i32;           // 印记 ID（buff:*）
  readonly targetPid: i32;    // 持有者精灵 pid
  readonly beforeCount: i32;  // 变化前数量（首次获得为 0）
  readonly beforeRound: i32;  // 变化前剩余回合（首次获得为 0）
  readonly count: i32;        // 当前数量（when = end 时为移除前快照）
  readonly round: i32;        // 当前剩余回合（when = end 时为移除前快照）
  readonly reason: string;    // attach / refresh / consume / round / count / remove
  readonly abnormal: i32;     // 是否为异常状态印记
  readonly negative: i32;     // 是否为不良状态印记
}
```

典型迁移示例：

```js
// 1. 弹性脂肪：首次获得时按体重初始化护盾点数（原 #onBuffStart）
#onBuff(this, start)
self.buff(buff.id).count = max(self.weight, 0);

// 2. 层数达到 A 层时获得 N 印记（原 #onBuffStart + #onChangeBuff 两条直接合并为一条！）
#onBuff(this, change)
if (eventBuff.beforeCount < $A && eventBuff.count >= $A) {
    self.attachBuff($N);
}

// 3. 寄生炸弹：回合到期按点数扣血（原 #onBuffDisappear(this, round)）
#onBuff(this, end, reason = round)
self.hp -= eventBuff.count;

// 4. 护盾点数耗尽获得 N 印记（原 #onBuffDisappear(this, count)）
#onBuff(this, end, reason = count)
self.attachBuff($N, count = $M);

// 5. 任意原因消失均触发（reason 默认 any 可省略）
#onBuff(this, end)
self.attachBuff($N);
```

### 9.2 状态拦截收口：`#onChangeStat` 并入 `#onStateChangeAttr`

全库仅有的 1 处 `#onChangeStat`（「换场不损失怒气」）通过 `#onStateChange` 结合 `arena.sourceStack` 与 `isFromSystem(system:401)` 直接迁移，彻底移除 `#onChangeStat`、`statEvent` 与 `eventStateChange.reason`：

```js
// 换场不损失怒气（原 #onChangeStat）
#onStateChange(self, anger, sub)
changeAttr(final, 0, condition = () => isFromSystem(system:401));
```

### 9.3 最终全编辑器 Hook 全景（共 14 个，按执行分层排序）

| 分组 | Hook（按顺序） | 内部写法 |
| :--- | :--- | :--- |
| **固定流程（8 个）** | 1. `#onGameStart()`<br>2. `#onGameEnd()`<br>3. `#onRoundStart()`<br>4. `#onRoundEnd()`<br>5. `#onTurnSelect()`<br>6. `#onTurnStart(target: self \| oppo)`<br>7. `#onTurnEnd(target: self \| oppo)`<br>8. `#onSkillDefault(target: this \| self \| oppo, when: any \| hit \| miss \| critical)` | 纯流程触发与副作用动作 |
| **属性与伤害管线（3 个）** | 9. `#onPetAttr(target, attr, *, phase = modify)`<br>10. `#onSkillAttr(target, attr, *, phase = modify)`<br>11. `#onDamageAttr(target, *, direction = dealt, channel = any, stage = calculate)` | 声明式 `changeAttr`（`#onPetAttr` 禁 `lazy`） |
| **变更事件（3 个）** | 12. `#onStateChange(target, attr, op, *, phase = before)`<br>13. `#onBuffChange(target, when, *, phase = after, attr = none, reason = any)`<br>14. `#onPetChange(target, when, *, reason = any)` | `onStateChange / onBuffChange` 的 `phase = before` 用 `changeAttr`，`after` 执行副作用；`onPetChange` 执行上场/离场副作用（`when: in \| out`，`reason: switch \| faint \| any`） |

### 9.4 全部淘汰 / 合并的旧 Hook（共 16 个旧 Hook 退出，新增 1 个 `#onBuff`，净减 15 个：26 → 11）

- **合并为 `#onBuff`（4 个）**：`#onBuffStart`、`#onBuffRefresh`、`#onBuffDisappear`、`#onChangeBuff`
- **并入 `#onDamageAttr`（1 个）**：`#onChangeHurt`
- **并入 `#onStateChangeAttr`（1 个）**：`#onChangeStat`
- **并入 `#onTurnStart`（1 个）**：`#onBeforeAction`（5 处现有用法均判断 `actionEvent.user == self`，迁入 `#onTurnStart(self)` 后可直接省去该判断）
- **废弃伤害事件（3 个）**：`#onAfterHurt`、`#onPetDamage`、`#onPetDamageEnd`
- **当前 0 用量周期事件（6 个，后续真遇到对应机制再按需加回）**：`#onGameEnd`、`#onUserReady`、`#onRoundStart`、`#onTurnEnd`、`#onPetSwitch`、`#onPetFaint`
