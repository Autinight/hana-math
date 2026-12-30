# Hana Math

Hana Math 是运行在 Hana App v2 上的数学研究与论文写作系统。Main 将原题拆成课题，研究员协作探索，独立的 Verifier 核验候选证明。通过核验并完成登记的命题可供项目引用。模型核验不提供形式化证明。

## 开始研究

在 Math 设置中配置 Main 和 Verifier，创建研究员。确认 Director 后，可以直接告诉它题目、成员和点数上限。

> 请把这道题交给 Iris 和 Rowan，同时最多使用 3 点，建好项目后开始研究。

在 Σ 研究看板查看课题、笔记与证明图。需要暂停、停止或恢复项目时，请 Director 或普通外部助手操作。Main 负责调动成员、调整研究方向和结题。

| 想做什么 | 从这里开始 |
|---|---|
| 选人、授权、调整并发点数 | [开始研究](packages/hana-math/README.md#开始研究) |
| 接续研究、换任 Main、查未退还的点数 | [初始化与恢复](packages/hana-math/README.md#初始化与恢复) |
| 找回旧项目、检索可复用的证明、查阅归档 | [研究库](packages/hana-math/README.md#研究库) |
| 读取证明、生成报告、判断是否覆盖原题 | [研究成果](packages/hana-math/README.md#看进展和结果) |
| 比较同一世代不同阶段的数学进展 | [代际健康评估](packages/hana-math/README.md#代际健康评估) |
| 固定稿件来源、审稿、编译和交付 | [论文工作室](packages/hana-math/README.md#论文工作室) |
| 整理线索并准备下一项研究 | [研究视野](packages/hana-math/README.md#研究视野) |

## 参与开发

先读[仓库规范](AGENTS.md)和[开发索引](docs/README.md)。按[开发说明](docs/development.md)准备匹配的 SDK，使用合成数据验证。版本和宿主权限见 [App 清单](packages/hana-math/manifest.json)，独立 Python 接口见[引擎说明](engine/README.md)。

## 致谢与许可

独立核验与分层记忆的设计受 Danus 启发。引擎保留上游 [Apache-2.0 许可证](engine/LICENSE)。看板依赖及字体的来源和许可见[第三方资源说明](packages/hana-math/ui/dashboard/SOURCES.md)。
