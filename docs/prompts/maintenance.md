# 只给开发者的两份备稿

[文案目录](README.md) · [现行开发指引](../../AGENTS.md) · [项目开发 Skill](../../.agents/skills/hana-app-dev/SKILL.md)

这两份只用于仓库协作。文件内相对链接按将来所在目录写。这里先给出全文，不替换开发指引，不加入研究工作区、角色 Skill 包或 App 的工具回执。开发验证可以用软件和合成数据，研究角色仍受文字数学约束。

## 根目录 AGENTS.md

```markdown
# Hana Math development

Read the [documentation index][documentation] and [development guide][development]. Check the [roadmap][roadmap] for the current scope. Use [hana-app-dev][skill] when changing App tools, reports or verification workflows.

Inspect the working tree first. Preserve changes you did not make. The App is in `packages/hana-math/`, the Python Core in `engine/` and software tests in `tests/`. Ground implementation claims in the current checkout, public entry points and observed results. Authorized project conversations may clarify design decisions.

Keep the existing SDK, creator authorization, task settlement and report archive contracts intact. Track mathematical judgments, citation checks and TeX builds independently. Use synthetic data and run the relevant tests. Verify Host behavior with the matching official SDK and an isolated Hana Host.

Leave research data, credentials and original sessions outside the checkout under Hana’s control. Install, deploy, publish or push only within the authorization for this task.

[documentation]: docs/README.md
[development]: docs/development.md
[roadmap]: docs/roadmap.md
[skill]: .agents/skills/hana-app-dev/SKILL.md
```

## .agents/skills/hana-app-dev/SKILL.md

```markdown
---
name: hana-app-dev
description: Develop and verify Hana Math v2 App tools, proof and manuscript workflows, reports, SDK integration, packaging or Host behavior.
---

# Work from the public entry point

Run `git status --short --branch`. Use the [development guide][development] to choose checks for the files you are changing. For documentation, check the index, active document list, relative links and section anchors.

## Trace the affected operation

Within the App, follow the published arguments in `research-tools.mjs` through normalization, the route, project authorization, any Core request and the final model-visible receipt. For reports, trace settlement and retrieval through `project-report-service.mjs`. For manuscripts, use [Paper Studio’s evidence rules][paper-studio-2.0-methodology] and check both delivery paths. For model text, compare the [writing drafts][drafts] with the currently selected behavior and authorized tools.

For example, a completed background task can have a saved artifact and an unconfirmed delivery. Test each state separately, including an old receipt arriving after a new run. Check that a rejected change leaves protected material intact.

## Check the SDK boundary

Keep manifest version 2, the package ID, local entry and icon consistent. Use `defineApp` and the bundled SDK. Check additions against `minAppVersion`, Host documentation, App Creator’s builder reference and `sdk/app-contract/`. Declare only the necessary capabilities and network scope. Additional grants belong to the Host’s review process.

Await tool registrations and preserve their disposal paths. Check the Host invocation against the project binding. Use `callToken` only for its own authorization. Never synthesize, log, persist or reuse it. Track session tasks through `sdk.tasks` and their returned IDs.

Use the existing services under `sdk.dataDir` for App data. Access user resources via `sdk.resources` and deliver attachments through the session-file path. Resource authorization and process filesystem permissions are separate. Retain the binding among manuscript files, citation records and reviews. Check that older reports remain readable.

## Verify the claim you will report

Exercise the relevant success, refusal, wrong-version, interrupted and recovery cases. Use the official `validate-app.mjs` for package checks. Its static checks cover packaging. Its `--smoke` mode loads the candidate in a temporary AppHost. The App Creator wrapper can locate official tools through `HANA_APP_TOOLS_ROOT`.

Use isolated scenarios for real session permissions, resource access, model execution or managed runtimes when that work is authorized. Keep any authorized live manuscript review tied to the intended manuscript and its original session.

Report changed files, actual commands and results, relevant Host and SDK versions, and any unverified boundary. Distinguish local edits, packaging, installation and observed runtime behavior.

[development]: ../../../docs/development.md
[paper-studio-2.0-methodology]: ../../../docs/design/paper-studio-2.0-methodology.md
[drafts]: ../../../docs/prompts/README.md
```

两块中的链接目标以原文件目录为基准。可在此查[索引](../README.md)、[开发说明](../development.md)、[路线图](../roadmap.md)、[方法论](../design/paper-studio-2.0-methodology.md)和[文案目录](README.md)。
