# Hana Math 开发索引

[使用说明](../packages/hana-math/README.md) · [环境与命令](development.md) · [验收场景](checklist.md) · [App 清单](../packages/hana-math/manifest.json)

## 按问题找入口

| 问题 | 先查 | 对照 |
|---|---|---|
| 哪些行为需要长期保护？ | [行为与验证依据](checklist.md#行为与验证依据) | [测试取舍](../AGENTS.md#测试取舍) · [合成项目](checklist.md#合成项目) |
| 工具已注册，为什么调用失败？ | [启动、参数与授权](architecture/runtime.md#工具声明选择与授权) | [工具名与调用样例](prompts/catalog.md) |
| 模型实际会收到哪些内容？ | [提示词源稿](prompts/README.md) · [角色与装配](prompts/inventory.md) | [收件检查](prompts/checks.md) |
| 谁能建项、派工、暂停或停止？ | [项目与 Goal](architecture/projects.md) | [派工和停止](checklist.md#派工和停止) |
| 为什么恢复后没有开工，能否换 Main？ | [恢复前查哪份记录](architecture/projects.md#恢复前查哪份记录) | [换任条件](architecture/projects.md#何时换-main) |
| 谁能改笔记，待机后谁能收到消息？ | [协作与记录](architecture/research.md#课题委派与记录) | [消息投递](architecture/research.md#消息去哪了) |
| 候选通过了核验，为什么还不能引用？ | [送审与登记](architecture/research.md#从候选到可引用的-fact) | [数学原文](checklist.md#数学原文) |
| 如何评估某一段研究带来的进展？ | [代际评估](architecture/research.md#代际评估) | [使用说明](../packages/hana-math/README.md#代际健康评估) · [区间隔离](checklist.md#代际评估) |
| 换证或撤证会影响哪些成果？ | [证明图、固定闭包与精炼](architecture/proofs.md) | [双证明场景](checklist.md#证明版本) |
| 研究库显示哪个版本，归档影响谁？ | [研究库与归档](architecture/projects.md#研究库与归档) | [Director 整理指引](prompts/skills-app.md#research-library) · [可见性验收](checklist.md#研究库) |
| 看板读取、页面选择或跟踪失效？ | [项目与看板的状态归属](architecture/projects.md#项目与看板的状态归属) | [快照与实时预览](checklist.md#隔离验证) |
| 稿件能编译，为什么还不能交付？ | [论文工作室](architecture/paper-studio.md) | [交付条件](architecture/paper-studio.md#为什么编译成功仍是-draft) |
| 如何核查研究视野的证据或转为项目？ | [研究视野](architecture/horizons.md) | [工具与授权](prompts/tools/horizons.md) |
| 写入超时，如何判断能否重试？ | [任务与 Core 回执](architecture/runtime.md#写入超时能否重试) | [Python 接口合同](../engine/CONTRACTS.md) |
| 如何验证并打包？ | [软件回归](checklist.md#软件回归) · [隔离宿主](checklist.md#隔离验证) | [macOS 离线包](checklist.md#macos-离线包) |

## 文档分工

[使用说明](../packages/hana-math/README.md)面向操作项目的人。架构页解释当前行为、决定依据和排障入口。工具原文只在[提示词库](prompts/README.md)维护，验证步骤放在[验收页](checklist.md)。

文档随行为更新。完成的计划、逐次测试结果和版本差异留在提交或交付记录里。修改后按[文档检查](development.md#只改文档)核对链接和生成内容。
