# Hana Math

Hana Math 是原生构建在 HanaAgent（App v2）上的自主数学研究与论文写作系统（思想受 Danus 启发，代码与架构已完全独立演进）。

## 接手本轮重构

**开发者从[施工导航](docs/README.md)进入。** 本轮要让研究员自主选择数学路线，由引擎保证授权、委托归属、独立核验和完整交付。**本轮交付 App 层逻辑私有池**，重建派工、调度与上下文交付，重构研究工具。使用现有私有会话，不等待 HanaAgent 支持私有 Subagent，不模拟原生线程或展示。

收到整轮实施委托后，先读 [AGENTS.md](AGENTS.md)，在仓库根目录执行 `git status --short --branch` 和 `node scripts/check-docs.mjs`。确认[施工清单](docs/checklist.md#给执行者)与[提示词仓库](docs/prompts/README.md)齐全；缺文件时先核对交接版本，不从旧实现猜测需求。

按清单完成全部已确认且可独立推进的工作。先核对基线，执行[已定规则 X01–X04](docs/checklist.md#x-已定规则与实施边界)，按模块验收后联调。角色、消息、Skill、工具和回执统一从提示词仓库取稿。缺少决定或宿主能力时只暂停受影响的部分，按任务号集中交付证据和缺口。无需补读聊天记录；安装、部署和发布另需授权。

## 核心架构

以下描述现有实现。旧项目的槽位和调度行为不约束新模式，切换范围见[重构边界](docs/roadmap.md#本轮重构边界)。

- **Verifier 门禁与事实图**：冷启动独立 Verifier 审阅候选证明，只有通过核验的命题才能经 `fact_submit` 进入不可变 Fact Graph DAG；模型核验不等于形式化证明。
- **Subgoal DAG 与事件驱动协同**：Main 统筹里程碑级扁平 `subgoal` DAG 及隔离 `subproject` 下钻；支持 1–7 个异构 Worker 在线扩容与自定义命名（`configure_workers`），持久项目中 Worker 通过 `math_worker_handoff` 交卷，Main 接收研究进展，只读 Explorer（`math_explore`）辅助路线规划。
- **按角色提供工具**：持久项目 Main 通过 `math_project_main` 和 `math_goal_main` 管理本项目，另按权限使用研究工具。输入归一化与严格 Schema 适配降低跨模型调用报错。
- **实时看板与 Paper Studio 2.0**：内置 Σ 实时事实图谱看板、进展报告，以及独立 5 角色论文起草、引文核验、盲审与受管 TeX 编译管线。
- **研究视野**：独立保存灵感与野望，按需核对项目依据。选定原生助手担任 Director 后，她可跨项目查证、与 Main 对话、整理提名和候选问题。建项与启动在原生对话中分别执行。

## 文档导航

- [文档总索引](docs/README.md)：按任务查设计依据、现有代码、文案和验收入口。
- [使用说明](packages/hana-math/README.md)：研究、看板、报告、论文写作、全文数学审稿与研究视野。
- [Python 引擎](engine/README.md)：零依赖核心包结构与接口合同。

全文审稿意见绑定到指定稿件和引用账本。软件测试不代表已用真实模型验收；Windows 真机运行尚未验证。

## 开发

本仓库包含 App 源码、Python 引擎、构建脚本与软件测试；安装包、研究数据与本机验收产物不入库。构建 App 需提供匹配的官方 Hana v2 SDK、预构建 UI 资源、头像及目标平台 Python 运行时。

单独运行 Python 引擎测试：`(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)`。

## 致谢与许可

核心设计理念受 Danus 的独立 Verifier 门禁与分层记忆范式启发；底层引擎保留上游 Apache-2.0 [引擎许可证](engine/LICENSE)，看板、数学渲染库及字体见各自目录的 LICENSE / NOTICE 文件。
