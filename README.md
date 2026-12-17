# Hana Math

Hana Math 是原生构建在 HanaAgent（App v2）上的自主数学研究与论文写作系统（思想受 Danus 启发，代码与架构已完全独立演进）。

## 开始使用

[使用说明](packages/hana-math/README.md)介绍研究项目、看板、报告和论文流程。在 Math 设置的「研究员 Worker」中点「＋」新建成员，点头像编辑或复制。通过「项目授权」选择成员，设置并发点数上限。也可以先建项目，等授权完成后再启动。已有槽位项目继续沿用原分工。

## 核心架构

- **项目与委托**由 Main 统筹。Main 可以派工、给正在研究的人送建议、明确改派或定向停止。建议保留当前任务，改派产生新版本。父题与子题共用点数，分别管理项目名单和私人笔记。
- **事实图**保存独立核验通过并经 Core 写入、回读的数学结论。笔记、文献线索、Explorer 建议和交卷摘要各有用途，均不能直接作为已验事实。模型核验不等于形式化证明。
- **进展与审查**分开处理。已验事实和交卷分别送达 Main。Main 无事时可结束本轮，仍须检查到期的进展与策略。Σ 看板展示项目、证明关系、工作状态和结算进度。
- **论文工作室**以固定来源组织起草、引文核验、独立审稿、盲读和受管 TeX 编译。审稿意见绑定稿件和引用账本。
- **研究视野**保存灵感、野望和候选问题。普通助手可整理档案和联系 Main。经核实的 Director 还可按用户指定的范围管理项目名单。

## 文档导航

- [文档总索引](docs/README.md)：按任务查现有代码、设计依据、文案和验证记录。
- [使用说明](packages/hana-math/README.md)：研究、看板、报告、论文写作、全文数学审稿与研究视野。
- [Python 引擎](engine/README.md)：零依赖核心包结构与接口合同。

日常研究遇到异常时可参考[实测指引](docs/checklist.md)。开发优先级见[路线图](docs/roadmap.md)，已确认的问题和验证结果见[修复清单](docs/confirmed-fixes.md)。

## 开发

先读 [AGENTS.md](AGENTS.md)、[开发说明](docs/development.md)和[文档索引](docs/README.md)。使用合成数据验证。安装包、研究数据与本机验收产物不入库。构建 App 需提供匹配的官方 Hana v2 SDK、预构建 UI 资源、头像及目标平台 Python 运行时。

单独运行 Python 引擎测试可用 `(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)`。

## 致谢与许可

核心设计理念受 Danus 的独立 Verifier 门禁与分层记忆范式启发；底层引擎保留上游 Apache-2.0 [引擎许可证](engine/LICENSE)，看板、数学渲染库及字体见各自目录的 LICENSE / NOTICE 文件。
