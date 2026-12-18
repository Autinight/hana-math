# 待修缺陷与待排查事项

[文档索引](README.md) · [路线图](roadmap.md) · [实测指引](checklist.md) · [验证方法](development.md#按改动选择验证)

本文只保留后续开发与维护仍须处理的缺陷、现场排查与发布阻塞。1.1.0–1.1.2 已闭环的验证与修复记录已归档，见[查阅历史资料](roadmap.md#查阅历史资料)。

**当前基线状态（`codex/confirmed-fixes-56`）。** 当前分支在 `4690ce4` 之上合并包含 1.1.3 送审回执文案、三批跨模块行为返工以及工具文案修订。下列发布阻塞清零、升版并重做验收前，**不得以「1.1.3 纯文案变更」口径发布或打包**。

## 待修与发布阻塞

- [ ] **对齐发布版本与打包口径。** [manifest.json](../packages/hana-math/manifest.json) 与 [package.json](../package.json) 仍标 `1.1.3`，但当前分支已包含多模块行为变更。提交与打包前须统一升版，按实际变更范围重跑回归、隔离宿主冒烟与打包验证。

## 待排查：送审后运行失败，提交仍在核验中

**2026-12-18 11:15–11:19（UTC+8），项目 `6649`，实机。** 两份 `fact_submit` 均返回 `pending:true` 和提交编号，随后运行均以 `MODEL_TURN_FAILED` 结束，研究员停在 `cleanup`，各占 1 点。对账时两份提交已进入 `verifying`。

| 研究员与委托版本 | 运行短号 | 提交短号 | `reconcile_runs(inspect)` 唯一阻塞项 |
|---|---|---|---|
| Rose v2 | `4490c784` | `a7036f2b` | `SUBMISSION_UNSETTLED` |
| Iris v4 | `f0292e83` | `20551625` | `SUBMISSION_UNSETTLED` |

**归因待查。** 两次 `verification_reads` 均返回 `VERIFIER_NOT_CLEAN_COMPLETED`，未给出核验会话编号，无法确认核验器是否读稿。[会话适配器](../packages/hana-math/research-sessions.mjs)将 `stopReason: error` 映射为 `MODEL_TURN_FAILED`，仅凭此码不能判定出错角色。现场反馈 Verifier 模型配置未及时切换，尚无出错请求的直接证据。随后 Goal 报 `MAIN_CONTROL_MAIN_INTERRUPTED`，关联性未确认。

**现场恢复。** 仅对上述两条已失败运行执行授权对账，均已结清，未将旧提交登记为 Fact。第 11 代新 Main 已接管，两人均可接单。恢复调度不代表核验故障已修复。

**复验要求。** 在[隔离环境](checklist.md#隔离验证)分别模拟 Worker 送审后收尾失败、Verifier 启动失败和核验中途失败。核对[轮次控制器](../packages/hana-math/research/run-execution.mjs)与[提交记录](../packages/hana-math/research/verification.mjs)：能定位失败角色和阶段，保留原稿与对账依据，不把执行失败记作数学退稿；核验仍在途时不提前退点，确认终止后提交与席位能一并结清。覆盖迟到裁决和重启，确认不重复登记、不重复退点。
