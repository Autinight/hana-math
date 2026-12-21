# Hana Math

Hana Math 是原生构建在 HanaAgent（App v2）上的自主数学研究与论文写作系统（思想受 Danus 启发，代码与架构已完全独立演进）。

**开发候选版 2.0.3**：普通持久项目使用 Objective 协作。请先看[使用说明](packages/hana-math/README.md)、[行为设计书](docs/design/objective-tools.md)和[验收记录](docs/checklist.md)。旧研究项目不自动迁移，本次切换不删除旧文件。

## 开始使用

在 Math 设置的「研究员 Worker」中点「＋」新建成员，点头像编辑或复制。用「项目授权」选择成员，设置并发点数上限。可以先建项，授权完成后再启动。

## 普通持久研究

- **课题与团队**。Main 围绕原题设立课题，派遣一人或多人，指定或更换 Leader。成员可待机，保留会话、职责与占点。转组后使用新委派。
- **事实与证明**。同一命题可有多份独立核验通过的证明，当前采用的一份决定依赖边。切换证明不改变命题编号。撤证与撤销命题分开处理。模型核验不等于形式化证明。
- **进展与结题**。同题成员收到新成果和交流；Main 接收报告并定期审查。结题固定选定成果及其前件，不自动宣称已有正式原题证明。Σ 看板展示课题、团队、笔记与证明图。
- **论文工作室**以固定来源组织起草、引文核验、独立审稿、盲读和受管 TeX 编译。审稿意见绑定稿件和引用账本。
- **研究视野**保存灵感、野望和候选问题。普通助手可整理档案和联系 Main。经核实的 Director 还可按用户指定的范围管理项目名单。

## 文档导航

- [文档总索引](docs/README.md)：按任务查现有代码、设计依据、文案和验证记录。
- [使用说明](packages/hana-math/README.md)：研究、看板、报告、论文写作、全文数学审稿与研究视野。
- [Python 引擎](engine/README.md)：零依赖核心包结构与接口合同。

[交付验收](docs/checklist.md)涵盖真实收件、证明版本与论文来源；[问题清单](docs/confirmed-fixes.md)保留尚需复验的现场故障。

## 开发

先读 [AGENTS.md](AGENTS.md)、[开发说明](docs/development.md)和[文档索引](docs/README.md)。使用合成数据验证。安装包、研究数据与本机验收产物不入库。构建 App 需提供匹配的官方 Hana v2 SDK、预构建 UI 资源、头像及目标平台 Python 运行时。

单独运行 Python 引擎测试可用 `(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)`。

## 致谢与许可

核心设计理念受 Danus 的独立 Verifier 门禁与分层记忆范式启发；底层引擎保留上游 Apache-2.0 [引擎许可证](engine/LICENSE)，看板、数学渲染库及字体见各自目录的 LICENSE / NOTICE 文件。
