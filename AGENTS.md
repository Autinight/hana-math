# Hana Math 开发指引

- 先读[文档总索引](docs/README.md)与[开发说明](docs/development.md)，按改动选择[验收场景](docs/checklist.md)。修改 Hana v2 App 工具、报告或验证流程时，使用项目 Skill [hana-app-dev](.agents/skills/hana-app-dev/SKILL.md)。
- `packages/hana-math/` 是 App，`engine/` 是 Python Core，`tests/` 是软件测试。以当前检出、公开入口和验证结果为准。已有授权的项目对话可补充决策背景。
- 先检查工作树，保留他人未提交的改动。沿用现有 App SDK、创建者权限、任务结算与报告归档机制。模型判断、引文核验和 TeX 编译各有独立证据。
- 用合成数据开发并跑相关测试。使用匹配的官方 SDK 和隔离 Hana Host 验证宿主行为。工作树之外的研究数据、凭据和原始会话由 Hana 管理。部署、发布和推送按当次任务授权执行。
