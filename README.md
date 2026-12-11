# Hana Math

Hana Math 是原生构建在 HanaAgent 上的多角色数学证明系统：main 统筹 `subgoal` DAG 并派工，worker 提交候选证明，独立冷启动 verifier 审阅，全视野只读 explorer 辅助路线规划；通过核验的事实进入项目事实图。模型核验不等于形式化证明。

- [文档总索引](docs/README.md)：开发说明、当前路线图与架构设计。
- [开始使用](packages/hana-math/README.md)：研究、看板、报告、论文导出与全文数学审稿。
- [Python 引擎](engine/README.md)：运行环境与接口合同。

全文审稿意见绑定到指定稿件和引用账本。软件测试不代表已用真实模型验收；Windows 真机运行尚未验证。

## 开发

这里提供 App 源码、Python 引擎、构建脚本和软件测试。安装包、研究数据和本机验收产物不入库。构建 App 需从有权使用的 HanaAgent 开发环境提供匹配版本的 SDK、预构建 UI 库、所用头像资源，以及目标平台的 Python 运行时。

在仓库根目录可单独测试 Python 引擎：`(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)`。

## 上游许可

保留随相关代码附带的许可证与署名：引擎底层算法与数据结构保留上游 Apache-2.0 [引擎许可证](engine/LICENSE)；看板、数学渲染库及字体见各自目录内的 LICENSE、NOTICE 或 `licenses/` 文件。
