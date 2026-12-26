# 研究视野（Research Horizons）

[工具与参数](../prompts/tools/horizons.md) · [数学成果语义](proofs.md#活跃图与固定闭包) · [项目控制](projects.md) · [验收](../checklist.md)

研究视野保存跨项目的数学线索。灵感可以是一句疑问或一个构造，野望是值得长期探索的方向。两者无需项目或提名即可建档，可多对多关联，解除关联不删除正文。**收录不表示已证，候选不等于立项，建项也不等于启动研究。**

## 档案归属与助手身份

[App 装配](../../packages/hana-math/index.js)把档案、来源、证据和交接接到[五个外部工具](../../packages/hana-math/horizons/tools.mjs)。普通外部助手和 Director 共用这些入口。状态都在 App 数据目录，按用途分开：

| 位置 | 负责什么 | 不授予什么 |
|---|---|---|
| [horizons/archive.json](../../packages/hana-math/horizons/archive.mjs) | 全局档案、正文版本、关联和写入回执 | 不归单个项目、会话或 Director 所有。 |
| [horizons/access.json](../../packages/hana-math/horizons/access.mjs) | Director 的助手标识、绑定代次、凭证摘要和 `staffing` 资格 | 绑定不等于已授权某个项目的人员名单。 |
| [horizons/handoffs.json](../../packages/hana-math/horizons/handoffs.mjs) | 候选交接草案、执行状态、项目与任务标识 | 交接键不代替项目权限、名单或启动回执。 |

`withAuthor` 先尝试确认 Director。宿主 `storage.agent()` 隐式定位调用者，服务核对凭证、代次和助手资格，不接受自报身份。未取得该身份时可独立核对外部助手资格；已经以 Director 身份受理的业务失败不能降级重试。换任不转移原任务或改写历史署名。只有经可信入口授予 `staffing` 资格的当前 Director 才能用 `math_staffing` 代为变更项目授权，普通档案编辑权不能扩大名单。

## 档案与项目边界

- `math_horizons` 查摘要、详情与提醒，`math_horizons_write` 建档、修订、批注或调整关联。版本冲突时重读当前内容；同一身份下用相同幂等键重送相同请求返回原回执，不同内容则冲突。
- `math_horizons_curate` 处理提名和候选。采纳、合并、暂缓、拒绝都保留出处和理由；合并同时核对提名与目标灵感的版本。候选只列实际选用的灵感与野望，不沿普通关联扩展，也不把来源变成证明前件。
- `currentArchive` 按[项目元数据](../../packages/hana-math/horizons/sources.mjs)筛选依赖项目的记录：来源必须是非暂存的 Objective 项目。候选跟随明确选用的来源，普通关联不会让独立条目一起消失。这是读取时筛选，不迁移或删除原档。遇到条目不可见，先核对原 `projectId`，不要改写成新一代的编号。

## 从线索核对证据

`math_horizons_sources` 的 `search_sources` 省略 `projectIds` 时按查询当下发现项目，传入只筛选本次。`partial` 或 `unreadable` 为真时，空结果不能解释为没有资料。用 `locate` 区分来源代次与现役项目。[精炼回顾](../../packages/hana-math/horizons/reviews.mjs)逐项收录或跳过，启动只核对已有进度的项目，其余按需读。搜索命中和回顾都只是线索。

[工具声明](../../packages/hana-math/horizons/tools.mjs)、[在线写档](../../packages/hana-math/horizons/archive.mjs)和[备份导入](../../packages/hana-math/horizons/transfer.mjs)共用[主张与引用规则](../../packages/hana-math/horizons/validation.mjs)。每版最多 8 项互异的正文原句，每项最多 4 份引用。导入另核对备份结构、历史版本覆盖的来源项目、作者、回执与校验和。详情中附带的复核结果不能写回引用。

[逐项核对](../../packages/hana-math/horizons/evidence.mjs)把主张绑定到正文中的原句。查 Fact 用 `projectId + factId`；指定固定版本仍要给该 Fact，并成对补齐 `artifactId + contentHash`。前者调用 Core 的 `proof_fact_evidence` 只读检查闭包，不建版、不恢复归档；后者查指定版本，不跟随规范指针。两路都核对闭包成员、原件摘要、当前有效性和[派生来源](proofs.md#派生与溯源)。

| 有效依据 | 主张状态 |
|---|---|
| 原文完全一致，或显式合取 `(P) ∧ (Q)` 各项均有依据 | `verified` |
| 仅部分合取项有依据 | `partially_verified` |
| 有精确否定 `¬(P)` | `refuted`；同时有完整正面依据则 `needs_review` |
| 没有有效依据 | 未给引用或全部为 `not_covered` 时为 `unverified`；有失效、标识错配或来源不可查的引用时为 `needs_review`。 |

不从标题、子串或近义改写推断覆盖。失效依据退出判断，其他完整依据仍可支持同一主张。[提醒](../../packages/hana-math/horizons/alerts.mjs)只提示可能受影响；详情、Markdown 导出与交接时重新查证，不能用旧提醒或没有提醒代替检查。

## 候选与项目交接

`math_horizons_handoff` 在原生对话中分步执行，不经设置页审批，也不限定最初会话。按 `candidateGoalId` 或 `projectId` 用 `links` 找回交接。

1. `prepare` 要求候选为 `open`，固定候选版本、来源版本与主张状态、建项方式、成员档案身份和额度，返回 `handoffId`。不建项，不授予名单。候选或来源变化后重新准备。
2. `execute` 复核后建项，两路均用 `startGoal: false`。`create` 可挂只读参考项目；`derive_new_goal` 要核对指定证明的身份、哈希与有效性，只挂载所选闭包。同题换代不走此入口。
3. `check` 经[项目服务](../../packages/hana-math/project/access.mjs)核对权限、原始输入与实际回执。派生还须核对来源项目、证明标识和哈希。错配时保留标识并停止，不重复派生。迟到回执只补原版本的关联。
4. `start` 要求项目已就绪、尚未受 Goal 管理且跳过了自动启动。重新核对候选与来源、原成员身份、实际项目名单和额度。即使罗马名一样，人员档案换了也不能据此启动。

**回执不明先 `check`。** 不自动重建或补启动；只有派生结果为 `create_unconfirmed` 且没有项目标识时，才可用同一 `handoffId` 重试 `execute`。`start_unconfirmed` 不能靠再发一次 `start` 消除；另一路已启动 Goal 也不能证明原请求成功。

## 安全写入与恢复

单进程内串行写档，版本与幂等回执同快照提交。档案损坏不当空档处理。[快照写入](../../packages/hana-math/horizons/storage.mjs)关闭临时文件后复核权限和目录，再原子替换。宿主 Node `--permission` 禁用 `fsync`，原子替换不承诺断电持久性。

导出 Markdown 时只保留共享注释。[JSON 备份](../../packages/hana-math/horizons/transfer.mjs)只含当前可见的数学档案、历史版本、来源、关联和幂等回执，不含绑定、项目、会话、派工或交接执行状态。[恢复入口](../../packages/hana-math/horizons/routes.mjs)单份上限 16 MiB，校验和不能认证作者。仅把可信备份恢复到空档案；目标环境按同一项目规则筛选，重查保留条目的主张，当前绑定不变。

## 本地验证

按[开发说明](../development.md#首次准备开发环境)取得 `NODE26`。从仓库根目录用合成数据运行，布局输出用新目录。身份问题查[外部工具集成](../../tests/horizons-integration.test.mjs)，来源问题查[逐代溯源](../../tests/horizons-provenance.test.mjs)与[真实 Core 取证](../../tests/horizons-fact-service.test.mjs)，回执问题查[交接](../../tests/horizons-handoffs.test.mjs)。权限测试另起受限子进程，页面布局不能替代它。

```sh
"$NODE26" --test tests/horizons-*.test.mjs tests/permission-writes.test.mjs
mkdir -p dist
./node_modules/.bin/electron tests/horizons-ui-layout.cjs packages/hana-math/ui dist/horizons-layout-01
```
