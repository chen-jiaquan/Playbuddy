# L1 冷启动群体先验（G1）

## 口径与合规边界

G1 阶段 `projection.enabled=false`、`community.enabled=false`，服务端没有真实匿名聚合批次；但决策卡在 G1 就必须给出「现在发 vs 再等 3 天」的 7 日到账区间与关系成本。因此 `docs/spec/ruleset.json` 的 `cold_start_priors` 是一组**保守、可解释的占位先验**：

- **来源**：产品设计 + 合规评审人工设定的相对趋势（例如「对方自述走流程且在承诺窗口内时，再等 3 天的关系成本更低」），**不是真实用户样本，不构成统计结论**。
- **展示要求**：必须与真实 `baseline_snapshot` 区分，界面标注「待校准的群体先验」与 `sample_note`；不得写「X% 的用户如何」「样本 n=24 的真实统计」。
- **替换条件**：G2 起当 `agg_event` 满足 `n>=20`（两维 `n>=30`）、滞后 30 天、取整与互补抑制闸门，并由 Worker 发布首个 `baseline_snapshot` 后，决策引擎按 `baseline_ref` 切换到真实匿名聚合快照；旧先验随 `ruleset_version` 归档可回滚。
- **禁止**：不得由个体回款结果在线重拟合（只允许 `slow_contraction`，单笔权重 ≤ 0.02、累计 ≤ 0.20），不得按城市/细分行业/精确金额/精确日期下钻。

## 维度与字段

| 字段 | 枚举 | 说明 |
| --- | --- | --- |
| `blocker_code` | 走流程 / 最近忙 / 承诺又拖 / 验收未过 / 无回应 / 其他 | 与 `local_case.blocker_code` 一致 |
| `overdue_bucket` | 0-7 / 8-30 / 31-90 / 90+ | 逾期天数分桶，`>90` 记 `90+` |
| `now` / `wait3` | `km_7d_range`, `relation_cost`, `n` | 7 日到账区间按 5% 取整；关系成本 1..5；`n` 为占位参考量，仅用于格式校验 |

## 维护责任

产品负责人 + 合规负责人共同签署先验表；每次调整必须升 `ruleset_version`，并通过 golden vector 契约测试（`packages/core/test/golden-vectors.test.ts`）。
