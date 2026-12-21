# 研究视野（Research Horizons）

**1.1.7 实现基线。** 以下说明用于查找独立档案、受信身份和项目关联路径。新版不沿用依赖旧项目的条目，范围见[实施路线](../roadmap.md#现行边界)。

研究视野保存跨项目的数学材料。灵感可以只是一句疑问或一个构造，野望描述值得长期探索的方向。两者无需项目或提名即可独立建档、检索和修订。它们可以多对多关联；解除一条关联不删除正文或其他联系。收录不表示已证，选题也不等于立项。

## 档案归属与助手身份

[全局档案](../../packages/hana-math/horizons/archive.mjs)位于 App 数据目录的 `horizons/archive.json`，不属于某个项目、会话或 Director。普通外部助手和 Director 共用[六个工具](../../packages/hana-math/horizons/tools.mjs)：`math_horizons` 查档，`math_horizons_write` 编辑，`math_horizons_curate` 审阅提名和整理候选，`math_horizons_sources` 查来源，`math_horizons_contact` 联系 Main，`math_horizons_handoff` 交接选题。

[绑定](../../packages/hana-math/horizons/access.mjs)与授权项目名单分开。普通助手可以整理档案，不能扩大项目授权。只有通过可信入口确认的当前 Director 可经 `math_staffing` 代为保存指定名单。换绑不转移历史署名或原任务。`horizons/access.json` 只存助手标识、绑定代次和凭证摘要。工具调用时由宿主的 `storage.agent()` 隐式定位调用者，核对凭证、当前代次和助手资格，不接受自报身份。换任不改历史署名，原助手保留普通权限。已按 Director 身份受理的操作失败后，不换身份重试。

在 [2.0.3 的协作流程](objective.md)中，Main 固定选用 `math_horizons_dialogue`，其 `reply` 只能答复发给本人的有效请求。外部助手和 Director 通过独立研究视野工具查阅档案、处理审阅和追溯来源。审阅可采纳、合并、暂缓或拒绝；合并同时核对提名与灵感版本，保留原文、来源和理由。[回顾](../../packages/hana-math/horizons/reviews.mjs)逐项收录或跳过，启动时只补读已有进度的项目，新项目按需读。

## 从线索核对证据

`search_sources` 省略 `projectIds` 时在查询时发现项目，传入只筛选本次。命中和回顾都是线索。按原 `projectId` 追溯事实，另查现役代际；换代不改旧引用。主张按正文版本引用 `projectId + factId`，固定证明须再成对提供 `artifactId + contentHash`。

[逐项核对](../../packages/hana-math/horizons/evidence.mjs)只把当前有效且闭包覆盖的事实计作依据。Core 的 `proof_fact_evidence` 只读检查依赖闭包，不创建证明或恢复剪枝；派生基座[逐跳比对身份与内容哈希](../../tests/horizons-provenance.test.mjs)。只识别原文一致、明确合取 `(P) ∧ (Q)` 的逐项覆盖和精确否定 `¬(P)`，不猜测等价改写。漏通知也要在再读时复核；失效依据退出判断，其他完整证明仍可独立支持主张。历史出处不代表当前有效。

## 候选与项目交接

候选记录问题和动机，可暂放或放弃。只列实际选用的灵感和野望，不沿关联扩展，更不自动成为证明前驱。[交接](../../packages/hana-math/horizons/handoffs.mjs)在原生对话中进行，不经设置页审批，也不限定最初会话。

1. `prepare` 固定开放候选的版本、来源版本与主张状态、建项方式、拟用的人员身份与额度，返回 `handoffId`，不建项。候选或来源变化须重新准备。
2. `execute` 建项，两路都传 `startGoal: false`。`create` 的参考项目只供阅读；`derive_new_goal` 先复核一份固定证明的有效性，只挂载所选闭包。同题换代不走此入口。
3. `check` 经[项目服务](../../packages/hana-math/project/access.mjs)核对创建者权限、原始输入和实际回执。派生还要比对回执与 `derivedFrom` 的源项目、证明标识和哈希。错配时保留项目标识，停止交接，不重复派生。项目就绪并完成授权后，`start` 复核来源、原成员身份、项目名单与额度。名字被他人复用时不能据此启动。

跨会话可用 `links` 找回交接。回执不明先 `check`，不自动重建或补启动；仅派生结果未知且无项目标识时可复用原交接键重试。迟到回执只补原版关联，不能授权过期启动。见[丢回执与错配测试](../../tests/horizons-handoffs.test.mjs)。

## 安全写入与恢复

单进程内串行写档，正文版本与幂等回执同快照提交；版本冲突或档案损坏时拒绝覆盖。[快照写入](../../packages/hana-math/horizons/storage.mjs)关闭临时文件后复核权限和目录，再原子替换。匹配宿主的 Node `--permission` 允许写数据目录但禁用 `fsync`，不能承诺断电持久性。

Markdown 用于阅读。[JSON 备份](../../packages/hana-math/horizons/transfer.mjs)仅含数学档案、历史版本、来源、关联及幂等回执，不含绑定、项目、会话、派工或交接执行状态。单份上限 16 MiB，校验和不能认证作者。只把可信文件恢复到空档案，保留当前绑定，在目标环境重查证据，来源缺失则待复核。

## 本地验证

在仓库根目录运行，布局输出须用新目录。合成测试覆盖[身份与恢复](../../tests/horizons-integration.test.mjs)、[投递与换任](../../tests/horizons-dialogue.test.mjs)及页面状态；[事实核对](../../tests/horizons-fact-service.test.mjs)部分用例调用真实 Python Core。[受限写入测试](../../tests/permission-writes.test.mjs)另起 `--permission` 子进程核对绑定和档案回执，不可用页面握手代替。

```sh
node --test tests/horizons-*.test.mjs tests/permission-writes.test.mjs
./node_modules/.bin/electron tests/horizons-ui-layout.cjs packages/hana-math/ui dist/horizons-layout-01
```

## 仍待实际使用验证

以下六项不阻塞开发交付，也不计作通过。隔离加载和单页布局不能验证真实调用身份、任务结算或主窗口切换。日常使用时逐项观察，暂停、换任或撤权用测试项目，不打断现役研究。只记宿主版本、必要标识和前后状态。

- **02 自主活动与对话同权**：绑定助手 A 为 Director，不填项目 ID。分别在原生对话和自主活动中写测试句，对照工具可见性、署名和版本。不改设置即可查项目甲及后建的乙。
- **03 主动询问、追问和指令**：Main 空闲、工作中及 Goal 暂停时，A 发问、追问，再要求先查四孔情形。分别记录发送受理、原 Main 答复和实际派工变化；受理不等于回复，任务完成也不证明执行。
- **04 暂停、恢复和换任对等**：同等初始条件下对照用户入口和 A 的状态查询、暂停、恢复、换任。旧答复仍署原发言人，换任中不投错对象，新请求只到新 Main。
- **13 三页独立导航**：无活动项目且未绑定时从主窗口分别打开看板、论文工作室和研究视野，再用两个合成项目复测。核对各页请求：后两页不轮询看板，看板不取稿件列表或档案正文。
- **14 旧稿、证明绑定与阅读位置**：记录旧稿版本、证明绑定及野望 B 的展开和滚动位置。切换看板项目后回访，核对原选择和引文账本，勿把账本当旧版快照。拒绝访问后旧正文消失；不能精确定位时只显示获准标识和页面入口。
- **22 换任和解绑**：保留一条待回复请求，将 Director 从 A 换为 B。核对 A 的 Director 专属调用失效、B 可查原档案和项目来源、回信任务结算且不投错会话。解绑后本地档案仍可读。
