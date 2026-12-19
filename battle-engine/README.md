# 赛尔号 DSL 对战引擎 (`battle-engine`)

零外部依赖的原生 ES Module 确定性对战引擎与可视化对战调试面板，直接读取 `../editor/client/data/demo.json` 和 `../editor/client/data/static-config.json` 实时编译运行。

## 启动与测试

```bash
cd battle-engine
npm run dev    # 启动本地服务 http://127.0.0.1:5179/
npm test       # 运行引擎自动化测试
```

## 核心特性

- **只读 `attr` + 两段式 `lazy` 结算（`src/attr-pipeline.js`）**：
  - `readPetAttr` / `readSkillAttr` 永远纯只读，禁止触发 `lazy` 回调或状态修改，并返回完整影响明细（如 `add 100（印记：xx）`、`add ?（技能：戏法零式）`）。
  - 实战正式取值通过 `settleSkillAttr` 执行三步流程：只读收集 → 在只读上下文外执行满足条件的未结算 `lazy` 并缓存 `{ ok, value }` → 清缓存后只读重算合并结果。
- **完整 DSL 内核（`src/engine.js`、`src/compiler.js`）**：
  - 覆盖全部 14 个 Hook、20 个系统效果、21 个扩展函数、8 阶段伤害管线（`calculate` → `split` → `immune` → `nullify` → `absorb` → `shield` → `survive` → `apply`）、`sourceStack` 因果栈、单实例不可重入与 `arena.end != 0` 最高优先级中断。
- **可视化编队与对战面板（`client/`）**：
  - 支持双方各配 1～6 只精灵、自选技能/性格/特性/纹章、初始天气与随机种子；对战中实时展示精灵六维、印记与技能计算属性影响列表及战斗日志。
