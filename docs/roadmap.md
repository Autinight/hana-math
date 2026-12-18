# 开发路线图

[文档索引](README.md) · [开发与验证](development.md) · [待修与待排查](confirmed-fixes.md)

## 当前重点

1. **清零当前基线缺陷与高优实机故障。** 先收口[待修缺陷与待排查](confirmed-fixes.md)和下方批量读取令牌失效，再对齐版本与打包；软件故障注入不替代真实宿主的任务投递与恢复验证。
2. **在实际研究中看效果。** 私有池、按名派工和研究工具已接入。日常关注[接题、核验、交卷、预览与长稿修订](checklist.md#日常实测)，不再按旧施工编号追进度。实测中出现的异常先核对接收方与记录，确认后再列为缺陷。
3. **按需补足环境证据。** 宿主权限、单次执行、撤权与故障恢复见[隔离验证](checklist.md#隔离验证)。Windows x64 安装运行和桌面端直接预览离线 HTML 仍待对应环境实测；离线打包或 PDF 打印不能代替。

## 现行边界

- **人员与资源。** 使用 [App 私有会话与任务](design/context-delivery.md#原生子代理边界)，未接入原生私有子代理或展示关联。只有用户的可信管理入口和经核实的 Director 能扩大名单。子项目只继承明确授权的子集，父子共享点数，精炼另受并发上限约束。旧项目沿用原槽位和作者键。
- **研究与交付。** 委托版本决定答卷与停止请求的归属。退稿须给出具体问题，不强求分类。长证明首调给正文，全图和前件闭包默认 `structure`，可直接请求 `full`。数学原文、独立核验、固定证明与论文审查分别按[研究运行时](architecture/research.md)、[证明版本](architecture/proofs.md)和[论文工作流](design/paper-studio-2.0-methodology.md)核对。
- **不随本轮启用。** `fact_diff` 三组独立分页已撤回。精炼分支的指导继承仍后置。Hook、压缩观察和请求尾注仅属可选实验，需另行授权。离线回放不能解释线上 `Request blocked`，也不能证明数学质量或成本改善。

## 待办事项

### Worker 批量读取 Fact 与错误追踪

**高优先级。** 2026-12-18 11:19–12:11（UTC+8），项目 `6649` 第 11 代，Iris 和 Rose 共调用 `fact_get` 56 次。按会话中连续发出、集中返回的请求分批计数；实际宿主并发度及故障原因待查。

| 同批 `fact_get` 数 | 批次 | 成功读取 | `app_resource_call_token_invalid` | 其他失败 |
|---|---:|---:|---:|---|
| 1 | 16 | 15/16 | 0 | 1 次 `CONTROL_TIMEOUT` |
| 2 | 10 | 20/20 | 0 | 无 |
| 3 | 4 | 8/12 | 4 | 无 |
| 4 | 2 | 4/8 | 3 | 1 次 `FACT_NOT_FOUND` |

- [ ] **排查并修复同批读取的调用令牌失效。** 六批含 3 或 4 次读取的请求每批都只成功两次，失败位置不固定。在[隔离宿主](checklist.md#隔离验证)用 1 至 4 条有效 Fact 对照串行与同批读取，核对每次调用的授权和生命周期。验收时所有合法请求都应返回对应正文；混入不存在的 ID 时，仅该项报 `FACT_NOT_FOUND`。不得放宽令牌校验。
- [ ] **保留运行诊断和工具指标中的原始错误码。** 上述 7 次令牌错误在 Worker 回执中有明确代码，`doctor` 的 `workerToolFailures` 却记作 `RESEARCH_TOOL_FAILED`，`tool_metrics` 的 `recentErrors.errorCode` 为空、聚合归入 `UNKNOWN`。用同一组失败调用核对三处错误码及计数，确保可区分令牌失效、超时和 Fact 不存在，不记录令牌值或研究正文。

### 同一研究员按配置跨项目复用宿主实例

**已实现并完成软件与隔离宿主验收（HanaAgent 1.6.74-beta）。** 保留不同研究员独立宿主身份和「新配置不改变在途工作」边界，不采用单实例原地改写。已从[私有研究员实例](../packages/hana-math/researcher-host.mjs)的 ID 哈希中移除 `projectId`，按 `(profileId, romanName, model, thinkingLevel, prompts)` 生成 `schemaVersion: 2` 不可变实例。同人同配置跨项目、子项目和派生项目共用一个实例，手动头像随人保留；修改模型、思考强度、罗马名或人格提示词时仍新建实例。1.1.1 现存 14 个按项目创建的旧实例保留兼容，清理另行授权。

- [x] **补齐跨项目并发保护。** 在[私有研究员实例](../packages/hana-math/researcher-host.mjs)按 `agentId` 串行化创建、初始化与配置更新，防止两项目并发首次派工冲突。同步 `displayName` 时按档案版本单调更新，避免延迟派工将旧显示名覆写回宿主。
- [x] **核对宿主隔离并更新指引。** 在 `inspectResearcher` 确认宿主 `experiencePolicy.enabled === false`（如接口返回该字段），已更新[手动替换头像指引](architecture/projects.md#手动替换新实例的会话头像)为按 `profileId` 处理 `schemaVersion: 2` 实例，并在[私池会话标题](../packages/hana-math/research/run-runtime.mjs)加入项目短标。
- [x] **完成软件与隔离宿主验收。** 已补跨项目并发派工、旧 `displayName` 竞争和旧 `schemaVersion: 1` 运行记录兼容测试（`tests/researcher-host.test.mjs`、`tests/main-goal-worker-integration.test.mjs`），并在[隔离验证](checklist.md#隔离验证)实测同一 `hmr-*` 实例跨项目不同工作区并发收发、更新标题、定向停止、重启恢复与默认 Worker 角色 `experiencePolicy`。

## 查阅历史资料

| 要找什么 | 去哪里查 |
|---|---|
| 1.1.0–1.1.3 历史验证、首轮 51 项、1.1.1–1.1.2 复审修复与返工决策流水 | 本机 `docs/archive/2026-12-18-1.1.x/README.md`。干净检出可用 `git show 4690ce4:docs/validation-1.1.0.md` 与 `git show 4690ce4:docs/confirmed-fixes.md`。 |
| 研究协作重构、逐工具验收、旧版复现、提示词初稿及开发备稿 | 本机 `docs/archive/2026-12-18/README.md`。完整快照包含整理前未提交的文档。干净检出可用 `git show 9ab58f8:docs/checklist.md` 查已提交的施工单；同法可查其他旧稿。 |
| 早期架构、项目承继、研究视野等阶段计划 | 本机 `docs/archive/2026-12-16/README.md`。用 `git ls-tree -r --name-only f94e20c -- docs` 查已提交的旧路径。 |

`docs/archive/` 按仓库约定仅保存在本机。归档保留当时的判断、命令和相对链接，不作为当前接口或授权依据。
