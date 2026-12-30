# 已注册入口的合成输入样本

[文案目录](README.md) · [何时给模型示例](receipts.md#如何选择示例) · [校验范围](checks.md) · [工具索引](catalog.md)

**仅供开发与审阅。** 每个数组元素是一项独立调用的参数，不传外层数组，各行无执行顺序。不同用例可复用合成编号，数学背景、身份、审批、材料与运行状态相互独立。此文件不随工具下发。不得把测试中的确认值、收件人、答案、判定或标识填到真实请求。

普通持久研究从 [T60](#t60-main_objective) 开始，按[当前职务](inventory.md#普通持久研究的工具)选用注册入口。严格声明保留要求的空键。

## T01 math_project

[工具文案](tools/project.md#t01-math_project)

外部助手的项目管理。按人停止或复核需项目号与获准罗马名。`finalize` 省略 `factIds` 仅请求建议。`operator_save` 以前置同意为准。

```json
[
  {"action":"operator_read"},
  {"action":"operator_save","answers":{"language":"English"}},
  {"action":"ipc_usage","projectId":"project-example-001"},
  {"action":"set_research_mode","researchMode":"focused","projectId":"project-example-001"},
  {"action":"attach_reference","referenceProjects":[{"projectId":"project-reference-002","label":"Boundary estimates"}],"projectId":"project-example-001"},
  {"action":"detach_reference","referenceProjectIds":["project-reference-002"],"projectId":"project-example-001"},
  {"action":"create","problem":"Prove that $\\sum_{k=1}^n(2k-1)=n^2$ for every integer $n\\geq 1$.","startGoal":false},
  {"action":"resume_setup","projectId":"project-example-001"},
  {"action":"list","limit":5,"query":"boundary"},
  {"action":"status","projectId":"project-example-001"},
  {"action":"stop","researcher":"Iris","projectId":"project-example-001"},
  {"action":"result","projectId":"project-example-001","limit":10},
  {"action":"result","projectId":"project-example-001","factId":"d0fb9ec26403982b"},
  {"action":"graph","projectId":"project-example-001"},
  {"action":"dashboard_snapshot","projectId":"project-example-001"},
  {"action":"dashboard_overview","projectId":"project-example-001"},
  {"action":"dashboard_follow","projectId":"project-example-001"},
  {"action":"dashboard_unfollow","projectId":"project-example-001"},
  {"action":"doctor","projectId":"project-example-001"},
  {"action":"recheck","researcher":"Iris","projectId":"project-example-001","runId":"run-example-001"},
  {"action":"reconcile_runs","projectId":"project-example-001","mode":"inspect"},
  {"action":"verification_reads","projectId":"project-example-001","runId":"run-example-001","submissionId":"sub-example-001"},
  {"action":"finalize","projectId":"project-example-001"},
  {"action":"summary","projectId":"project-example-001","language":"English"},
  {"action":"summary_status","projectId":"project-example-001","reportId":"report-4a8e5b63-0f2d-4b3f-a602-4102ac146523"},
  {"action":"summary_result","projectId":"project-example-001","reportId":"report-4a8e5b63-0f2d-4b3f-a602-4102ac146523"},
  {"action":"summary_stop","projectId":"project-example-001","reportId":"report-4a8e5b63-0f2d-4b3f-a602-4102ac146523"},
  {"action":"create","problem":"Prove $x^2\\geq 0$ for every real $x$.","researchers":["Iris","Rowan"],"capacity":3,"startGoal":false}
]
```

## T02 math_library

[工具文案](tools/project.md#t02-math_library)

```json
[
  {"action":"list","query":"boundary"},
  {"action":"list","archived":true},
  {"action":"read","projectId":"project-example-001"},
  {"action":"read","projectId":"project-example-001","artifactId":"pa-0123456789ab"},
  {"action":"update","projectId":"project-example-001","dossier":"The comparison argument settles uniqueness under the prescribed boundary values."}
]
```

## T03 math_goal

[工具文案](tools/control.md#t03-math_goal)

`start` 需要明确授权，切换 Main 和恢复调度分别确认。

```json
[
  {"action": "start", "projectId": "project-example-001", "authorized": true},
  {"action": "resume", "projectId": "project-example-001"},
  {"action": "status", "projectId": "project-example-001"},
  {"action": "pause", "projectId": "project-example-001"},
  {"action": "stop", "projectId": "project-example-001"}
]
```

## T06 math_research

[工具文案](tools/study.md#t06-math_research)

```json
[
  {"action":"run","problem":"Prove that $\\sum_{k=1}^n(2k-1)=n^2$ for every integer $n\\geq 1$.","timeoutSeconds":300},
  {"action":"status","runId":"run-example-001"},
  {"action":"result","runId":"run-example-001"},
  {"action":"stop","runId":"run-example-001"},
  {"action":"setup_status","runId":"run-example-001"},
  {"action":"set_tool_mode","runId":"run-example-001","role":"worker","toolMode":"full"}
]
```

## T10 math_verification_report

[工具文案](tools/study.md#t10-math_verification_report)

```json
[
  {
    "verification_report": {"summary":"For each $1\\leq k\\leq n$, $2k-1=k^2-(k-1)^2$. Summing this identity cancels all intermediate squares, leaving $n^2-0^2=n^2$.","critical_errors":[],"gaps":[]},
    "verdict": "correct", "repair_hints": ""
  },
  {
    "verification_report": {"summary":"The proof requires $0\\in\\Sigma$.","critical_errors":[],"gaps":[{"location":"First density estimate","issue":"The argument has no lower density estimate when $0\\notin\\Sigma$.","reason":"incomplete"}]},
    "verdict": "wrong",
    "repair_hints": "Give a separate argument for $0\\notin\\Sigma$ or state the extra hypothesis."
  }
]
```

## T10 math_coverage_report

[工具文案](tools/study.md#t10-math_verification_report)

```json
[
  {
    "verification_report": {"summary":"The conclusion proves the requested inequality for every real number.","critical_errors":[],"gaps":[]},
    "verdict": "correct", "repair_hints": ""
  },
  {
    "verification_report": {"summary":"The conclusion treats positive inputs only. The requested statement includes zero.","critical_errors":[],"gaps":[{"location":"Conclusion","issue":"The case $x=0$ is missing.","reason":"incomplete"}]},
    "verdict": "wrong", "repair_hints": "Prove the missing case $x=0$ under the original hypotheses."
  }
]
```

## T13 math_reference_read

[工具文案](objective.md#tool-math_reference_read)

```json
[
  {"action":"list"},
  {"action":"problem","reference":"project-reference-002"},
  {"action":"fact_search","reference":"project-reference-002","query":"spectral gap"},
  {"action":"fact_get","reference":"project-reference-002","factId":"7c5a91de8420b613","section":"full","proofId":"15b8dbcf533cf308"}
]
```

## T15 search_arxiv_theorems

[工具文案](tools/planning.md#t15-search_arxiv_theorems)

```json
[
  {"query": "A compact free boundary minimal surface $\\Sigma$ in the Euclidean unit ball $B^3$ satisfies $\\operatorname{Area}(\\Sigma) \\ge \\pi$.", "num_results": 5}
]
```

## T20 fact_submit

[工具文案](objective.md#tool-fact_submit)

```json
[
  {
    "title": "Sum of consecutive odd numbers",
    "statement": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.",
    "proof": "Since $2k-1=k^2-(k-1)^2$, the sum telescopes to $n^2-0^2=n^2$."
  },
  {"factId":"7c5a91de8420b613","proof":"The first $n$ odd integers form an arithmetic progression with mean $(1+2n-1)/2=n$. Its sum is therefore $n^2$."}
]
```

## T21 fact_get

[工具文案](objective.md#tool-fact_get)

```json
[
  {"factId":"d0fb9ec26403982b"},
  {"factId":"7c5a91de8420b613","section":"statement"},
  {"factId":"7c5a91de8420b613","section":"proofs"},
  {"factId":"7c5a91de8420b613","section":"proof","proofId":"15b8dbcf533cf308"}
]
```

## T22 fact_search

[工具文案](objective.md#tool-fact_search)

```json
[
  {"query":"spectral gap","limit":5}
]
```

## T32 fact_revoke

[工具文案](objective.md#tool-fact_revoke)

```json
[
  {"action":"preview","factId":"7c5a91de8420b613","proofId":"15b8dbcf533cf308"},
  {"action":"revoke_proof","factId":"7c5a91de8420b613","proofId":"15b8dbcf533cf308","reason":"The argument divides by a quantity that can vanish."},
  {"action":"revoke_fact","factId":"7c5a91de8420b613","reason":"The stated bound fails on the unit disk."}
]
```

## T33 math_proof_refinement

[工具文案](tools/refinement.md#t33-math_proof_refinement)

外部管理者处理计划、读取、定向停止和疑误处理。分支内部动作见同号 Refiner 声明。

```json
[
  {
    "action": "plan_save", "projectId": "project-example-001", "baseArtifactId": "pa-0123456789ab",
    "contentHash": null, "planId": null, "branchId": null, "taskId": null, "name": "Direct bound",
    "objective": "Derive the same lower bound without invoking compactness.", "type": "bypass",
    "constraints": {"forbidFactIds":["7c5a91de8420b613"],"startFactIds":null,"targetFactIds":null,"preserveFactIds":null,"allowFactIds":null,"preferredMethods":null,"excludedMethods":null},
    "taskBudget": {"maxWorkers":2,"maxRounds":null,"maxFacts":null,"timeoutSeconds":null}, "status": null,
    "reason": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "researcher": null,
    "workerTask": null, "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "plan_get", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": "rp-7777777777777777777777777777777777777777777777777777777777777777", "branchId": null, "taskId": null,
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null, "status": null,
    "reason": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "researcher": null,
    "workerTask": null, "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "plan_start", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": "rp-7777777777777777777777777777777777777777777777777777777777777777", "branchId": null, "taskId": null,
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null, "status": null,
    "reason": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "researcher": null,
    "workerTask": null, "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "branch_list", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": null, "taskId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "researcher": null, "workerTask": null, "runId": null,
    "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "branch_get", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "researcher": null, "workerTask": null, "runId": null,
    "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "task_list", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "researcher": null, "workerTask": null, "runId": null,
    "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "task_get", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "researcher": null, "workerTask": null, "runId": null,
    "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "context_layer", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab", "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": "L1",
    "query": null, "fields": null, "cursor": null, "limit": null, "researcher": null, "workerTask": null,
    "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "context_layer", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": "L4",
    "query": "outward conormal", "fields": null, "cursor": null, "limit": null, "researcher": null,
    "workerTask": null, "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "stop_worker", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "researcher": null, "workerTask": null, "runId": "run-example-001",
    "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "resolve_error", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null,
    "reason": "Independent review located the compensating sign in the normal convention.", "layer": null,
    "query": null, "fields": null, "cursor": null, "limit": null, "researcher": null, "workerTask": null,
    "runId": null, "force": null, "outcome": "no_error", "confirmRevoke": null
  }
]
```

## T33 math_team_refinement

[工具文案](tools/refinement.md#t33-math_proof_refinement)

绑定的新分支 Refiner。`projectId` 留空使用绑定项目。定向停止核对原运行和研究员。

```json
[
  {
    "action": "branch_list", "projectId": null, "branchId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "kind": null, "claim": null, "detail": null, "workerTask": null, "runId": null, "timeoutSeconds": null,
    "force": null, "targetStatement": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": null, "researcher": null
  },
  {
    "action": "branch_get", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "kind": null, "claim": null, "detail": null, "workerTask": null, "runId": null,
    "timeoutSeconds": null, "force": null, "targetStatement": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "import_facts", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null,
    "factIds": ["d0fb9ec26403982b"], "toStatus": null, "status": null,
    "reason": "The bound uses the signed conormal identity.", "handoff": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "kind": null, "claim": null, "detail": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "task_create", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": "Derive the same lower bound without invoking compactness.", "type": "bypass", "constraints": null,
    "taskBudget": null, "factIds": null, "toStatus": null, "status": null, "reason": null, "handoff": null,
    "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "kind": null, "claim": null,
    "detail": null, "workerTask": null, "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "task_list", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "kind": null, "claim": null, "detail": null, "workerTask": null, "runId": null,
    "timeoutSeconds": null, "force": null, "targetStatement": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "task_get", "projectId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "kind": null, "claim": null, "detail": null, "workerTask": null, "runId": null,
    "timeoutSeconds": null, "force": null, "targetStatement": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "task_transition", "projectId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": "paused",
    "status": null, "reason": "An assumption needs review.", "handoff": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "kind": null, "claim": null, "detail": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "context_layer", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null,
    "toStatus": null, "status": null, "reason": null, "handoff": null, "layer": "L1", "query": null, "fields": null,
    "cursor": null, "limit": null, "kind": null, "claim": null, "detail": null, "workerTask": null, "runId": null,
    "timeoutSeconds": null, "force": null, "targetStatement": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "context_layer", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": "L4", "query": "outward conormal", "fields": null,
    "cursor": null, "limit": null, "kind": null, "claim": null, "detail": null, "workerTask": null, "runId": null,
    "timeoutSeconds": null, "force": null, "targetStatement": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "branch_memory_add", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "kind": "obstacle", "claim": "The sign of the boundary term still needs a proof.", "detail": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "run_worker", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null,
    "toStatus": null, "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null,
    "cursor": null, "limit": null, "kind": null, "claim": null, "detail": null,
    "workerTask": "Replace the sequential argument with a pointwise bound. Keep every boundary assumption.",
    "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": "branch-run-1", "researcher": "Iris"
  },
  {
    "action": "stop_worker", "projectId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "kind": null, "claim": null, "detail": null, "workerTask": null, "runId": "run-example-001",
    "timeoutSeconds": null, "force": null, "targetStatement": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null, "researcher": "Iris"
  },
  {
    "action": "prepare_review", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null,
    "factIds": ["d0fb9ec26403982b"], "toStatus": null, "status": null, "reason": null, "handoff": null, "layer": null,
    "query": null, "fields": null, "cursor": null, "limit": null, "kind": null, "claim": null, "detail": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "replacementMap": null,
    "commentary": "The proof now uses only the stated boundary hypotheses.", "idempotencyKey": null,
    "researcher": null
  },
  {
    "action": "report_error", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": ["d0fb9ec26403982b"],
    "toStatus": null, "status": null,
    "reason": "The integration by parts changes the boundary orientation without changing the sign.", "handoff": null,
    "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "kind": null, "claim": null,
    "detail": null, "workerTask": null, "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  }
]
```

## T34 math_paper

[工具文案](tools/manuscript.md#t34-math_paper)

`authorize_proposal` 和 `reject_proposal` 是两项独立决定。授权示例以对指定提案和基线已明确同意为前提。

```json
[
  {
    "action": "list_sources", "projectId": null, "paperId": null, "title": null,
    "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "inspect_source", "projectId": "project-example-001", "paperId": null,
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "role_status", "projectId": null, "paperId": null, "title": null,
    "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "create", "projectId": null, "paperId": null, "title": null, "brief": null,
    "autoDraft": false, "idempotencyKey": "paper-1",
    "sources": [{"projectId": "project-example-001", "artifactId": "pa-0123456789ab", "headlineFactIds": ["d0fb9ec26403982b"], "artifactContentHash": null, "label": null}],
    "proposalId": null, "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null,
    "theme": null, "revisionScope": null, "instructions": null, "version": null, "includeArchived": null,
    "archived": null, "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null,
    "confirmMicroEdit": null
  },
  {
    "action": "resume", "projectId": null, "paperId": "paper-example-001", "title": null,
    "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "polish", "projectId": null, "paperId": "paper-example-001", "title": null,
    "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": "prose",
    "revisionScope": "prose_only", "instructions": "Clarify the transition into the boundary estimate.",
    "version": null, "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null,
    "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "list", "projectId": null, "paperId": null, "title": null, "brief": null,
    "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null,
    "baseArtifactId": null, "branchName": null, "reason": null, "theme": null, "revisionScope": null,
    "instructions": null, "version": null, "includeArchived": null, "archived": null, "query": null, "fields": null,
    "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "status", "projectId": null, "paperId": "paper-example-001", "title": null,
    "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "deliver", "projectId": null, "paperId": "paper-example-001",
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": "prose_only", "instructions": null, "version": "v2", "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "archive", "projectId": null, "paperId": "paper-example-001",
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": true,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "list_proposals", "projectId": null, "paperId": "paper-example-001",
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "authorize_proposal", "projectId": null, "paperId": "paper-example-001",
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null,
    "proposalId": "prop-0123456789ab", "authorized": true, "baseArtifactId": "pa-0123456789ab", "branchName": null,
    "reason": null, "theme": null, "revisionScope": null, "instructions": null, "version": null,
    "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null, "cursor": null,
    "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "reject_proposal", "projectId": null, "paperId": "paper-example-001",
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null,
    "proposalId": "prop-0123456789ab", "authorized": null, "baseArtifactId": null, "branchName": null,
    "reason": "The present proof already isolates the dependence.", "theme": null, "revisionScope": null,
    "instructions": null, "version": null, "includeArchived": null, "archived": null, "query": null, "fields": null,
    "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  }
]
```

## T35 paper_source_graph

[工具文案](tools/manuscript.md#t35-paper_source_graph)

```json
[
  {
    "action": "skeleton", "cursor": null, "projectId": null, "artifactId": null, "proofId": null, "factId": null,
    "factIds": null, "query": null, "anchorId": null, "depth": null, "limit": null
  },
  {
    "action": "map", "cursor": null, "projectId": "project-example-001", "artifactId": null, "proofId": null,
    "factId": null, "factIds": null, "query": null, "anchorId": null, "depth": null, "limit": null
  },
  {
    "action": "get", "cursor": null, "projectId": "project-example-001", "artifactId": null, "proofId": null,
    "factId": "d0fb9ec26403982b", "factIds": null, "query": null, "anchorId": null, "depth": null, "limit": null
  },
  {
    "action": "batch_get", "cursor": null, "projectId": "project-example-001", "artifactId": null, "proofId": null,
    "factId": null, "factIds": ["d0fb9ec26403982b","7c5a91de8420b613"], "query": null, "anchorId": null,
    "depth": null, "limit": null
  },
  {
    "action": "search", "cursor": null, "projectId": "project-example-001", "artifactId": null, "proofId": null,
    "factId": null, "factIds": null, "query": "boundary term", "anchorId": null, "depth": null, "limit": null
  },
  {
    "action": "neighbors", "cursor": null, "projectId": "project-example-001", "artifactId": null, "proofId": null,
    "factId": null, "factIds": null, "query": null, "anchorId": "d0fb9ec26403982b", "depth": 1, "limit": null
  },
  {
    "action": "get", "cursor": null, "projectId": "project-example-001", "artifactId": "pa-0123456789ab",
    "proofId": "15b8dbcf533cf308", "factId": "d0fb9ec26403982b", "factIds": null, "query": null, "anchorId": null,
    "depth": null, "limit": null
  }
]
```

## T36 paper_source_memory

[工具文案](tools/manuscript.md#t36-paper_source_memory)

```json
[
  {"action":"glossary","cursor":null,"projectId":"project-example-001"},
  {"action":"project_docs","cursor":null,"projectId":"project-example-001"}
]
```

## T37 paper_file

[工具文案](tools/manuscript.md#t37-paper_file)

Editor 使用本入口。其余四角各自选择声明，只能操作该轮获准的材料。

```json
[
  {
    "action": "list", "cursor": null, "dir": "versions/v1/manuscript", "path": null, "startLine": null,
    "endLine": null, "lineNumbers": null, "content": null, "oldText": null, "newText": null
  },
  {
    "action": "read", "cursor": null, "dir": null, "path": "versions/v1/manuscript/sections/boundary.tex",
    "startLine": 1, "endLine": 15, "lineNumbers": true, "content": null, "oldText": null, "newText": null
  },
  {
    "action": "write", "cursor": null, "dir": null, "path": "OUTLINE.md", "startLine": null, "endLine": null,
    "lineNumbers": null, "content": "# Argument\n\nFirst prove the sign lemma, then integrate the main inequality.",
    "oldText": null, "newText": null
  },
  {
    "action": "patch", "cursor": null, "dir": null, "path": "versions/v1/manuscript/sections/boundary.tex",
    "startLine": null, "endLine": null, "lineNumbers": null, "content": null, "oldText": "the conormal",
    "newText": "the outward conormal"
  }
]
```

## T37 paper_writer_file

[工具文案](tools/manuscript.md#t37-paper_file)

```json
[
  {
    "action": "list", "cursor": null, "dir": "versions/v1/manuscript", "path": null, "startLine": null,
    "endLine": null, "lineNumbers": null, "content": null, "oldText": null, "newText": null
  },
  {
    "action": "read", "cursor": null, "dir": null, "path": "versions/v1/manuscript/sections/boundary.tex",
    "startLine": 1, "endLine": 15, "lineNumbers": true, "content": null, "oldText": null, "newText": null
  },
  {
    "action": "write", "cursor": null, "dir": null, "path": "versions/v1/manuscript/sections/boundary.tex",
    "startLine": null, "endLine": null, "lineNumbers": null,
    "content": "\\section{Boundary estimate}\nUse the outward conormal.", "oldText": null, "newText": null
  },
  {
    "action": "patch", "cursor": null, "dir": null, "path": "versions/v1/manuscript/sections/boundary.tex",
    "startLine": null, "endLine": null, "lineNumbers": null, "content": null, "oldText": "the conormal",
    "newText": "the outward conormal"
  }
]
```

## T37 paper_review_file

[工具文案](tools/manuscript.md#t37-paper_file)

```json
[
  {
    "action": "list", "cursor": null, "dir": "versions/v1/manuscript", "path": null, "startLine": null,
    "endLine": null, "lineNumbers": null
  },
  {
    "action": "read", "cursor": null, "dir": null, "path": "versions/v1/manuscript/sections/boundary.tex",
    "startLine": 1, "endLine": 15, "lineNumbers": true
  }
]
```

## T37 paper_citation_file

[工具文案](tools/manuscript.md#t37-paper_file)

```json
[
  {
    "action": "list", "cursor": null, "dir": "versions/v1/manuscript", "path": null, "startLine": null,
    "endLine": null, "lineNumbers": null
  },
  {
    "action": "read", "cursor": null, "dir": null, "path": "versions/v1/manuscript/sections/boundary.tex",
    "startLine": 1, "endLine": 15, "lineNumbers": true
  }
]
```

## T37 paper_reader_file

[工具文案](tools/manuscript.md#t37-paper_file)

同一盲读轮次只读公开正文。写入固定路径的一份诊断，不能取其他作者或评审的材料。

```json
[
  {
    "action": "list", "cursor": null, "dir": "versions/v1/manuscript", "path": null, "startLine": null,
    "endLine": null, "lineNumbers": null, "content": null
  },
  {
    "action": "read", "cursor": null, "dir": null, "path": "versions/v1/manuscript/sections/boundary.tex",
    "startLine": 1, "endLine": 15, "lineNumbers": true, "content": null
  },
  {
    "action": "write", "cursor": null, "dir": null, "path": "versions/v1/reviews/diagnosis-delivery-v1.json",
    "startLine": null, "endLine": null, "lineNumbers": null,
    "content": "{\"mode\":\"delivery-checkup\",\"summary\":\"The sign convention is stated where needed.\",\"issues\":[],\"untouchedSections\":[\"Boundary estimate\"]}"
  }
]
```

## T38 paper_compile

[工具文案](tools/manuscript.md#t38-paper_compile)

```json
[
  {"version": "v1"}
]
```

## T39 paper_review_submit

[工具文案](tools/review.md#t39-paper_review_submit)

一份首审与具备独立复核证据的再审。二者必须来自受审版本的独立 Referee。

```json
[
  {
    "round": 1, "verdict": "major-revision", "summary": "The sign claim still needs justification.",
    "issues": [{"id": "REF-1", "severity": "must-fix", "category": "math-gap", "location": {"file": "sections/boundary.tex", "startLine": 14, "quote": "The boundary term is nonnegative.", "endLine": null, "label": null}, "problem": "The outward orientation does not determine the sign of the integrand.", "suggestion": "Evaluate the integrand with the boundary condition in force.", "isSourceGraphGap": null}],
    "resolutions": null
  },
  {
    "round": 2, "verdict": "accept",
    "summary": "The boundary condition now makes the integrand a square. The main bound follows by integration.",
    "issues": [],
    "resolutions": [{"issueId": "REF-1", "status": "resolved", "note": "The displayed identity before the integral supplies the missing inequality."}]
  }
]
```

## T40 paper_ledger_update

[工具文案](tools/review.md#t40-paper_ledger_update)

写前自足、修订补查和指出问题的审计是三组不同场景，不能从其排列推断同一论文的状态。

```json
[
  {
    "round": null, "stage": "pre_draft", "noExternalRefsNeeded": true, "auditVerdict": null, "auditSummary": null,
    "auditIssues": null, "entries": []
  },
  {
    "round": null, "stage": "revision", "noExternalRefsNeeded": null, "auditVerdict": null, "auditSummary": null,
    "auditIssues": null,
    "entries": [{"key": "BoundaryNote", "role": "prior_result", "status": "unverified", "motivation": "Check the related estimate.", "verifiedNote": "Only the title is available. No mathematical claim has been verified.", "title": null, "authors": null, "year": null, "venue": null, "arxiv": null, "doi": null, "verificationNote": null, "sourceUrl": null, "correctedBibtex": null}]
  },
  {
    "round": 1, "stage": "audit", "noExternalRefsNeeded": null, "auditVerdict": "issues-found",
    "auditSummary": "The boundary estimate could not be checked against the source.",
    "auditIssues": [{"key": "BoundaryNote", "severity": "must-fix", "file": "sections/boundary.tex", "problem": "The available source does not establish the attributed inequality.", "quote": null, "suggestion": null}],
    "entries": []
  }
]
```

## T41 paper_dispatch

[工具文案](tools/review.md#t41-paper_dispatch)

批量项共用外层版本，提案只存档。修订以已有授权为前提。

```json
[
  {
    "action": "dispatch", "runId": null, "theme": null, "revisionScope": null, "instructions": null,
    "role": "writer", "task": "Prove the boundary sign lemma using the stated normal convention.", "stage": null,
    "mode": null, "version": null, "section": "Boundary estimate", "factIds": ["d0fb9ec26403982b"],
    "files": ["versions/v1/manuscript/sections/boundary.tex"], "round": null, "authorResponse": null,
    "parallelGroup": null, "sourceProjectId": null, "sourceArtifactId": null, "changeCategory": null,
    "targetFactIds": null, "motivation": null, "candidateArgument": null, "affectedSections": null,
    "idempotencyKey": null, "suggestedScope": null, "items": null
  },
  {
    "action": "dispatch", "runId": null, "theme": null, "revisionScope": null, "instructions": null,
    "role": "citation", "task": "Identify the first publication of the estimate.", "stage": "pre_draft",
    "mode": null, "version": null, "section": null, "factIds": null, "files": null, "round": null,
    "authorResponse": null, "parallelGroup": null, "sourceProjectId": null, "sourceArtifactId": null,
    "changeCategory": null, "targetFactIds": null, "motivation": null, "candidateArgument": null,
    "affectedSections": null, "idempotencyKey": null, "suggestedScope": null, "items": null
  },
  {
    "action": "dispatch", "runId": null, "theme": null, "revisionScope": null, "instructions": null,
    "role": "reader", "task": "Check the transition from the reduction to the boundary statement.", "stage": null,
    "mode": "skeleton-check", "version": null, "section": null, "factIds": null, "files": null, "round": null,
    "authorResponse": null, "parallelGroup": null, "sourceProjectId": null, "sourceArtifactId": null,
    "changeCategory": null, "targetFactIds": null, "motivation": null, "candidateArgument": null,
    "affectedSections": null, "idempotencyKey": null, "suggestedScope": null, "items": null
  },
  {
    "action": "dispatch", "runId": null, "theme": null, "revisionScope": null, "instructions": null, "role": null,
    "task": null, "stage": null, "mode": null, "version": "v1", "section": null, "factIds": null, "files": null,
    "round": null, "authorResponse": null, "parallelGroup": null, "sourceProjectId": null, "sourceArtifactId": null,
    "changeCategory": null, "targetFactIds": null, "motivation": null, "candidateArgument": null,
    "affectedSections": null, "idempotencyKey": null, "suggestedScope": null,
    "items": [{"role": "referee", "task": "Assess the mathematical argument as written.", "round": 1, "stage": null, "mode": null, "section": null, "factIds": null, "files": null, "authorResponse": null}, {"role": "citation", "task": "Check every attribution against its source.", "stage": "audit", "round": 1, "mode": null, "section": null, "factIds": null, "files": null, "authorResponse": null}]
  },
  {
    "action": "status", "runId": "prun-5d9d991e-8e6", "theme": null, "revisionScope": null, "instructions": null,
    "role": null, "task": null, "stage": null, "mode": null, "version": null, "section": null, "factIds": null,
    "files": null, "round": null, "authorResponse": null, "parallelGroup": null, "sourceProjectId": null,
    "sourceArtifactId": null, "changeCategory": null, "targetFactIds": null, "motivation": null,
    "candidateArgument": null, "affectedSections": null, "idempotencyKey": null, "suggestedScope": null,
    "items": null
  },
  {
    "action": "result", "runId": "prun-5d9d991e-8e6", "theme": null, "revisionScope": null, "instructions": null,
    "role": null, "task": null, "stage": null, "mode": null, "version": null, "section": null, "factIds": null,
    "files": null, "round": null, "authorResponse": null, "parallelGroup": null, "sourceProjectId": null,
    "sourceArtifactId": null, "changeCategory": null, "targetFactIds": null, "motivation": null,
    "candidateArgument": null, "affectedSections": null, "idempotencyKey": null, "suggestedScope": null,
    "items": null
  },
  {
    "action": "stop", "runId": "prun-5d9d991e-8e6", "theme": null, "revisionScope": null, "instructions": null,
    "role": null, "task": null, "stage": null, "mode": null, "version": null, "section": null, "factIds": null,
    "files": null, "round": null, "authorResponse": null, "parallelGroup": null, "sourceProjectId": null,
    "sourceArtifactId": null, "changeCategory": null, "targetFactIds": null, "motivation": null,
    "candidateArgument": null, "affectedSections": null, "idempotencyKey": null, "suggestedScope": null,
    "items": null
  },
  {
    "action": "start_polish", "runId": null, "theme": "structure", "revisionScope": "math",
    "instructions": "Reorder the estimates by logical dependence.", "role": null, "task": null, "stage": null,
    "mode": null, "version": null, "section": null, "factIds": null, "files": null, "round": null,
    "authorResponse": null, "parallelGroup": null, "sourceProjectId": null, "sourceArtifactId": null,
    "changeCategory": null, "targetFactIds": null, "motivation": null, "candidateArgument": null,
    "affectedSections": null, "idempotencyKey": null, "suggestedScope": null, "items": null
  },
  {
    "action": "propose_refinement", "runId": null, "theme": null, "revisionScope": null, "instructions": null,
    "role": null, "task": null, "stage": null, "mode": null, "version": null, "section": null, "factIds": null,
    "files": null, "round": null, "authorResponse": null, "parallelGroup": null,
    "sourceProjectId": "project-example-001", "sourceArtifactId": "pa-0123456789ab",
    "changeCategory": "eliminate_lemma", "targetFactIds": ["d0fb9ec26403982b"],
    "motivation": "The current proof assumes compactness.",
    "candidateArgument": "Seek a pointwise lower bound by completing the square in the boundary integrand. The remaining question is its sign.",
    "affectedSections": null, "idempotencyKey": "proposal-1",
    "suggestedScope": {"taskType": "bypass", "forbidFactIds": ["7c5a91de8420b613"], "preserveFactIds": null, "preferredMethods": null, "excludedMethods": null, "objective": null},
    "items": null
  },
  {
    "action": "list_proposals", "runId": null, "theme": null, "revisionScope": null, "instructions": null,
    "role": null, "task": null, "stage": null, "mode": null, "version": null, "section": null, "factIds": null,
    "files": null, "round": null, "authorResponse": null, "parallelGroup": null, "sourceProjectId": null,
    "sourceArtifactId": null, "changeCategory": null, "targetFactIds": null, "motivation": null,
    "candidateArgument": null, "affectedSections": null, "idempotencyKey": null, "suggestedScope": null,
    "items": null
  }
]
```

## T42 paper_deliver

[工具文案](tools/review.md#t42-paper_deliver)

三条分别表示初稿或数学检查、引文修订与纯文字修订。

```json
[
  {"version": "v1", "revisionScope": "math", "waiveIssues": null, "confirmMicroEdit": null, "staleDiffSummary": null},
  {"version": "v2", "revisionScope": "citation_only", "waiveIssues": null, "confirmMicroEdit": null, "staleDiffSummary": null},
  {"version": "v2", "revisionScope": "prose_only", "waiveIssues": null, "confirmMicroEdit": null, "staleDiffSummary": null}
]
```

## T43 start_refinement

[工具文案](tools/proof.md#t43-start_refinement)

```json
[
  {
    "projectId": "project-example-001", "baseArtifactId": "pa-0123456789ab",
    "objective": "Derive the same lower bound without invoking compactness.", "workerTask": null, "type": "bypass",
    "idempotencyKey": "direct-1", "detail": null
  }
]
```

## T44 submit_refinement_review

[工具文案](tools/proof.md#t44-submit_refinement_review)

```json
[
  {
    "projectId": "project-example-001", "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "candidateRootFactIds": ["d0fb9ec26403982b"],
    "replacementMap": [{"oldFactId": "7c5a91de8420b613", "newFactId": "d0fb9ec26403982b", "relation": "exact", "newAssumptions": null, "assumptionsConfirmed": null, "downstreamRebuiltFactIds": null, "note": null}],
    "detail": null
  }
]
```

## T45 create_paper_from_artifact

[工具文案](tools/proof.md#t45-create_paper_from_artifact)

```json
[
  {
    "projectId": "project-example-001", "artifactId": "pa-0123456789ab", "title": null, "brief": null,
    "autoDraft": false, "idempotencyKey": "paper-pin-1", "detail": null
  }
]
```

## T46 fork_project_from_proof

[工具文案](tools/proof.md#t46-fork_project_from_proof)

新题与旧题换代分开。第二条仅在明确同意冻结旧代后才可能成立。

```json
[
  {
    "sourceProjectId": "project-example-001", "mode": "derive_new_goal", "sourceArtifactId": "pa-0123456789ab",
    "sourceBranchId": null, "seedRootFactIds": null, "title": null,
    "newProblem": "Under the same assumptions, characterize the equality cases.", "confirmSupersede": null,
    "startGoal": false, "idempotencyKey": "equality-1", "detail": null
  },
  {
    "sourceProjectId": "project-example-001", "mode": "supersede_goal", "sourceArtifactId": null,
    "sourceBranchId": "rb-0123456789ab", "seedRootFactIds": ["d0fb9ec26403982b"], "title": null, "newProblem": null,
    "confirmSupersede": true, "startGoal": false, "idempotencyKey": "continuation-1", "detail": null
  }
]
```

## T47 manage_proof_artifact

[工具文案](tools/proof.md#t47-manage_proof_artifact)

单根已结题例与独立成果例互相独立。切换族指针需另获确认。

```json
[
  {
    "action": "list", "projectId": "project-example-001", "artifactId": null, "rootFactIds": null,
    "artifactKind": null, "targetStatement": null, "title": null, "artifactFamilyId": null,
    "setCanonical": null, "target": null, "confirm": null, "cursor": null, "detail": null
  },
  {
    "action": "get", "projectId": "project-example-001", "artifactId": "pa-0123456789ab", "rootFactIds": null,
    "artifactKind": null, "targetStatement": null, "title": null, "artifactFamilyId": null,
    "setCanonical": null, "target": null, "confirm": null, "cursor": null, "detail": "full"
  },
  {
    "action": "extract", "projectId": "project-example-001", "artifactId": null, "rootFactIds": ["d0fb9ec26403982b"],
    "artifactKind": "goal_proof", "targetStatement": null, "title": null,
    "artifactFamilyId": null, "setCanonical": false, "target": null, "confirm": null, "cursor": null, "detail": null
  },
  {
    "action": "extract", "projectId": "project-example-001", "artifactId": null, "rootFactIds": ["7c5a91de8420b613"],
    "artifactKind": "independent_result",
    "targetStatement": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.", "title": null,
    "artifactFamilyId": null, "setCanonical": false, "target": null, "confirm": null,
    "cursor": null, "detail": null
  },
  {
    "action": "restore", "projectId": "project-example-001", "artifactId": "pa-0123456789ab", "rootFactIds": null,
    "artifactKind": null, "targetStatement": null, "title": null, "artifactFamilyId": null,
    "setCanonical": null, "target": "family", "confirm": true, "cursor": null, "detail": null
  }
]
```

## T48 decide_refinement_review

[工具文案](tools/proof.md#t48-decide_refinement_review)

五个决定互斥。两种发布都在项目内建立证明版本，与论文发表无关。

```json
[
  {
    "projectId": "project-example-001", "taskId": "rt-0123456789ab", "decision": "merge_promote",
    "reviewId": "rev-0123456789ab", "reviewDigest": null, "promoteCanonical": null, "confirm": true, "reason": null,
    "detail": null
  },
  {
    "projectId": "project-example-001", "taskId": "rt-0123456789ab", "decision": "save_alternative",
    "reviewId": "rev-0123456789ab", "reviewDigest": null, "promoteCanonical": null, "confirm": true, "reason": null,
    "detail": null
  },
  {
    "projectId": "project-example-001", "taskId": "rt-0123456789ab", "decision": "continue", "reviewId": null,
    "reviewDigest": null, "promoteCanonical": null, "confirm": null,
    "reason": "Check the endpoint with a vanishing boundary term.", "detail": null
  },
  {
    "projectId": "project-example-001", "taskId": "rt-0123456789ab", "decision": "pause", "reviewId": null,
    "reviewDigest": null, "promoteCanonical": null, "confirm": null, "reason": null, "detail": null
  },
  {
    "projectId": "project-example-001", "taskId": "rt-0123456789ab", "decision": "abandon", "reviewId": null,
    "reviewDigest": null, "promoteCanonical": null, "confirm": true, "reason": null, "detail": null
  }
]
```

## T49 math_horizons

[工具文案](tools/horizons.md#t49-math_horizons)

```json
[
  {
    "action": "search", "cursor": null, "inspirationId": null, "aspirationId": null, "nominationId": null,
    "candidateGoalId": null, "kind": "inspiration", "query": "telescoping", "offset": null, "limit": null,
    "relatedTo": null, "originProjectId": null, "nominationStatus": null
  },
  {
    "action": "get", "cursor": null, "inspirationId": "inspiration-11111111111111111111111111111111",
    "aspirationId": null, "nominationId": null, "candidateGoalId": null, "kind": null, "query": null, "offset": null,
    "limit": null, "relatedTo": null, "originProjectId": null, "nominationStatus": null
  },
  {
    "action": "alerts", "cursor": null, "inspirationId": null, "aspirationId": null, "nominationId": null,
    "candidateGoalId": null, "kind": null, "query": null, "offset": null, "limit": null, "relatedTo": null,
    "originProjectId": null, "nominationStatus": null
  }
]
```

## T50 math_horizons_write

[工具文案](tools/horizons.md#t50-math_horizons_write)

主张是正文中的精确片段。两个引用样例分别对应单一事实和指定版本。

```json
[
  {
    "action": "create", "inspirationId": null, "aspirationId": null, "kind": "inspiration",
    "body": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.", "source": null, "shared": null,
    "claims": [{"statement": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.", "proofs": [{"projectId": "project-example-001", "factId": "d0fb9ec26403982b", "artifactId": null, "contentHash": null}]}],
    "originProjectId": null, "reviewId": null, "expectedVersion": null, "reason": null, "note": null,
    "idempotencyKey": "idea-1", "candidateGoalId": null, "type": null, "scope": null, "claimIndexes": null
  },
  {
    "action": "revise", "inspirationId": "inspiration-11111111111111111111111111111111", "aspirationId": null,
    "kind": null,
    "body": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$. Try writing $2k-1$ as the difference of consecutive squares.",
    "source": null, "shared": true,
    "claims": [{"statement": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.", "proofs": [{"projectId": "project-example-001", "factId": "d0fb9ec26403982b", "artifactId": "pa-0123456789ab", "contentHash": "3333333333333333333333333333333333333333333333333333333333333333"}]}],
    "originProjectId": null, "reviewId": null, "expectedVersion": 1, "reason": "Add the method.", "note": null,
    "idempotencyKey": "idea-2", "candidateGoalId": null, "type": null, "scope": null, "claimIndexes": null
  },
  {
    "action": "annotate", "inspirationId": "inspiration-11111111111111111111111111111111", "aspirationId": null,
    "kind": null, "body": "All intermediate terms cancel.", "source": "A direct expansion of the differences.",
    "shared": null, "claims": null, "originProjectId": null, "reviewId": null, "expectedVersion": 2, "reason": null,
    "note": null, "idempotencyKey": "annotation-1", "candidateGoalId": null, "type": "investigation",
    "scope": "Finite sums with $n\\geq 1$.", "claimIndexes": [0]
  },
  {
    "action": "link", "inspirationId": "inspiration-11111111111111111111111111111111",
    "aspirationId": "aspiration-22222222222222222222222222222222", "kind": null, "body": null, "source": null,
    "shared": null, "claims": null, "originProjectId": null, "reviewId": null, "expectedVersion": null,
    "reason": null, "note": null, "idempotencyKey": "link-1", "candidateGoalId": null, "type": null, "scope": null,
    "claimIndexes": null
  },
  {
    "action": "unlink", "inspirationId": "inspiration-11111111111111111111111111111111",
    "aspirationId": "aspiration-22222222222222222222222222222222", "kind": null, "body": null, "source": null,
    "shared": null, "claims": null, "originProjectId": null, "reviewId": null, "expectedVersion": null,
    "reason": null, "note": null, "idempotencyKey": "unlink-1", "candidateGoalId": null, "type": null, "scope": null,
    "claimIndexes": null
  }
]
```

## T51 math_horizons_curate

[工具文案](tools/horizons.md#t51-math_horizons_curate)

```json
[
  {
    "action": "review", "nominationId": "nomination-33333333333333333333333333333333",
    "inspirationId": "inspiration-11111111111111111111111111111111", "candidateGoalId": null, "status": null,
    "decision": "Merged", "expectedVersion": 1, "expectedInspirationVersion": 2,
    "reason": "Both records identify the same cancellation.", "body": null, "sourceInspirationIds": null,
    "sourceAspirationIds": null, "idempotencyKey": "merge-idea-1"
  },
  {
    "action": "candidate", "nominationId": null, "inspirationId": null, "candidateGoalId": null, "status": null,
    "decision": null, "expectedVersion": null, "expectedInspirationVersion": null,
    "reason": "The square identity provides a first example.",
    "body": "Which integer-valued polynomials are differences of consecutive values of an integer-valued polynomial?",
    "sourceInspirationIds": ["inspiration-11111111111111111111111111111111"], "sourceAspirationIds": null,
    "idempotencyKey": "candidate-1"
  },
  {
    "action": "revise_candidate", "nominationId": null, "inspirationId": null,
    "candidateGoalId": "candidate-44444444444444444444444444444444", "status": "open", "decision": null,
    "expectedVersion": 1, "expectedInspirationVersion": null, "reason": "Specify the coefficient ring.",
    "body": "For which $p\\in\\mathbb Z[x]$ does a polynomial $q\\in\\mathbb Z[x]$ satisfy $p(x)=q(x)-q(x-1)$?",
    "sourceInspirationIds": null, "sourceAspirationIds": null, "idempotencyKey": "candidate-2"
  }
]
```

## T52 math_horizons_sources

[工具文案](tools/horizons.md#t52-math_horizons_sources)

```json
[
  {
    "action": "list_reviews", "cursor": null, "projectId": "project-example-001", "reviewId": null, "offset": null,
    "limit": null, "artifactId": null, "contentHash": null, "factId": null, "inspirationId": null,
    "idempotencyKey": null, "contributionId": null, "decision": null, "reason": null, "projectIds": null,
    "query": null
  },
  {
    "action": "read_review", "cursor": null, "projectId": "project-example-001", "reviewId": "dr-0123456789ab",
    "offset": null, "limit": null, "artifactId": null, "contentHash": null, "factId": null, "inspirationId": null,
    "idempotencyKey": null, "contributionId": null, "decision": null, "reason": null, "projectIds": null,
    "query": null
  },
  {
    "action": "search_sources", "cursor": null, "projectId": null, "reviewId": null, "offset": null, "limit": null,
    "artifactId": null, "contentHash": null, "factId": null, "inspirationId": null, "idempotencyKey": null,
    "contributionId": null, "decision": null, "reason": null, "projectIds": null, "query": "finite differences"
  },
  {
    "action": "locate", "cursor": null, "projectId": "project-example-001", "reviewId": null, "offset": null,
    "limit": null, "artifactId": null, "contentHash": null, "factId": null, "inspirationId": null,
    "idempotencyKey": null, "contributionId": null, "decision": null, "reason": null, "projectIds": null,
    "query": null
  },
  {
    "action": "decide_contribution", "cursor": null, "projectId": "project-example-001",
    "reviewId": "dr-0123456789ab", "offset": null, "limit": null, "artifactId": null, "contentHash": null,
    "factId": null, "inspirationId": "inspiration-11111111111111111111111111111111",
    "idempotencyKey": "contribution-1",
    "contributionId": "hc-2222222222222222222222222222222222222222222222222222222222222222", "decision": "recorded",
    "reason": "The resulting idea records the cancellation identity.", "projectIds": null, "query": null
  },
  {
    "action": "check_fact", "cursor": null, "projectId": "project-example-001", "reviewId": null, "offset": null,
    "limit": null, "artifactId": null, "contentHash": null, "factId": "d0fb9ec26403982b", "inspirationId": null,
    "idempotencyKey": null, "contributionId": null, "decision": null, "reason": null, "projectIds": null,
    "query": null
  },
  {
    "action": "check_artifact", "cursor": null, "projectId": "project-example-001", "reviewId": null, "offset": null,
    "limit": null, "artifactId": "pa-0123456789ab",
    "contentHash": "3333333333333333333333333333333333333333333333333333333333333333", "factId": null,
    "inspirationId": null, "idempotencyKey": null, "contributionId": null, "decision": null, "reason": null,
    "projectIds": null, "query": null
  }
]
```

## T54 math_horizons_handoff

[工具文案](tools/horizons.md#t54-math_horizons_handoff)

两种准备方式互斥。`prepare` 固定明确名单与额度，`execute` 和 `start` 分别核对授权。

```json
[
  {
    "action": "prepare", "cursor": null, "candidateGoalId": "candidate-44444444444444444444444444444444",
    "expectedVersion": 2, "handoffId": null, "projectId": null, "sourceProjectId": null, "mode": "create",
    "sourceArtifactId": null, "contentHash": null, "idempotencyKey": "handoff-1", "researchers": ["Iris", "Rowan"],
    "capacity": 3, "referenceProjectIds": ["project-reference-002"]
  },
  {
    "action": "prepare", "cursor": null, "candidateGoalId": "candidate-44444444444444444444444444444444",
    "expectedVersion": 2, "handoffId": null, "projectId": null, "sourceProjectId": "project-example-001",
    "mode": "derive_new_goal", "sourceArtifactId": "pa-0123456789ab",
    "contentHash": "3333333333333333333333333333333333333333333333333333333333333333", "idempotencyKey": "handoff-2",
    "researchers": ["Iris", "Rowan"], "capacity": 3, "referenceProjectIds": null
  },
  {
    "action": "execute", "cursor": null, "candidateGoalId": null, "expectedVersion": null,
    "handoffId": "handoff-55555555555555555555555555555555", "projectId": null, "sourceProjectId": null,
    "mode": null, "sourceArtifactId": null, "contentHash": null, "idempotencyKey": null, "researchers": null,
    "capacity": null, "referenceProjectIds": null
  },
  {
    "action": "check", "cursor": null, "candidateGoalId": null, "expectedVersion": null,
    "handoffId": "handoff-55555555555555555555555555555555", "projectId": null, "sourceProjectId": null,
    "mode": null, "sourceArtifactId": null, "contentHash": null, "idempotencyKey": null, "researchers": null,
    "capacity": null, "referenceProjectIds": null
  },
  {
    "action": "start", "cursor": null, "candidateGoalId": null, "expectedVersion": null,
    "handoffId": "handoff-55555555555555555555555555555555", "projectId": null, "sourceProjectId": null,
    "mode": null, "sourceArtifactId": null, "contentHash": null, "idempotencyKey": null, "researchers": null,
    "capacity": null, "referenceProjectIds": null
  },
  {
    "action": "links", "cursor": null, "candidateGoalId": "candidate-44444444444444444444444444444444",
    "expectedVersion": null, "handoffId": null, "projectId": null, "sourceProjectId": null, "mode": null,
    "sourceArtifactId": null, "contentHash": null, "idempotencyKey": null, "researchers": null, "capacity": null,
    "referenceProjectIds": null
  }
]
```

## T55 math_context

[工具文案](tools/settings.md#t55-math_context)

探针需要模型调用授权，样本本身没有授予权限。

```json
[
  {"action": "status"},
  {"action": "role_status", "role": "worker"},
  {"action": "core_check"},
  {
    "action": "prepare", "problem": "Synthetic read test only.",
    "operatorProfile": "Use the supplied test material only.", "workerTask": "Read the diagnostic sample."
  },
  {"action": "inspect", "projectId": "project-example-001"},
  {"action": "probe", "projectId": "project-example-001", "role": "worker"},
  {"action": "probe_status", "probeId": "probe-example-001"},
  {"action": "probe_stop", "probeId": "probe-example-001"},
  {"action": "tool_metrics", "tool": "fact_get", "sinceMs": 3600000, "limit": 10}
]
```

## T56 math_settings

[工具文案](tools/settings.md#t56-math_settings)

角色修订、Director 代次和会话附件分别取自匹配的合成回执，不能混用。恢复假设已有可信文件且目标为空。

```json
[
  {
    "action": "get", "agentId": null, "expectedRevision": null, "roleId": null, "revision": null, "changes": null,
    "compilerPath": null, "fileId": null
  },
  {
    "action": "bind_director", "agentId": "example-advisor", "expectedRevision": 3, "roleId": null, "revision": null,
    "changes": null, "compilerPath": null, "fileId": null
  },
  {
    "action": "unbind_director", "agentId": null, "expectedRevision": 4, "roleId": null, "revision": null,
    "changes": null, "compilerPath": null, "fileId": null
  },
  {
    "action": "get_role", "agentId": null, "expectedRevision": null, "roleId": "worker", "revision": null,
    "changes": null, "compilerPath": null, "fileId": null
  },
  {
    "action": "save_role", "agentId": null, "expectedRevision": null, "roleId": "worker",
    "revision": "1111111111111111111111111111111111111111111111111111111111111111",
    "changes": {"thinkingLevel": "", "name": null, "latinName": null, "avatarFileId": null, "model": null, "identity": null, "agentsMd": null},
    "compilerPath": null, "fileId": null
  },
  {
    "action": "get_tex", "agentId": null, "expectedRevision": null, "roleId": null, "revision": null,
    "changes": null, "compilerPath": null, "fileId": null
  },
  {
    "action": "save_tex", "agentId": null, "expectedRevision": null, "roleId": null, "revision": null,
    "changes": null, "compilerPath": "", "fileId": null
  },
  {
    "action": "test_tex", "agentId": null, "expectedRevision": null, "roleId": null, "revision": null,
    "changes": null, "compilerPath": null, "fileId": null
  },
  {
    "action": "backup", "agentId": null, "expectedRevision": null, "roleId": null, "revision": null, "changes": null,
    "compilerPath": null, "fileId": null
  },
  {
    "action": "restore", "agentId": null, "expectedRevision": null, "roleId": null, "revision": null,
    "changes": null, "compilerPath": null, "fileId": "file-example-001"
  }
]
```

## T57 math_dashboard_view

[工具文案](tools/settings.md#t57-math_dashboard_view)

预览已注册，两个例子分别使用当时同页提供的完整描述符。

```json
[
  {
    "action": "bind", "projectId": "project-example-001", "documentId": "doc-example", "clientId": "client-example",
    "viewId": "view-example", "expectedRevision": 2
  },
  {
    "action": "unbind", "projectId": "project-example-001", "documentId": "doc-example",
    "clientId": "client-example", "viewId": "view-example", "expectedRevision": 2
  }
]
```

## T58 math_material_read

[工具文案](objective.md#tool-math_material_read)

```json
[
  {"path":"PROBLEM.md"},
  {"path":"OPERATOR.md"}
]
```

## T58 math_staffing

[工具文案](roster.md#b-动作与参数)

授权更新仅在已核对意愿、项目、名单、额度和当前版本时使用。合成的预期版本不代表已获授权。

```json
[
  {"action": "read", "projectId": "project-example-001"},
  {
    "action": "authorize", "projectId": "project-example-001", "expectedRevision": 2,
    "researchers": ["Iris", "Rowan"], "capacity": 3, "suspended": ["Rowan"]
  }
]
```

## T58 math_researcher

[工具文案](roster.md#t58-math_researcher)

```json
[
  {
    "action": "create", "romanName": "Iris", "displayName": "小林", "avatarFileId": "fixture-avatar",
    "description": "Checks equality cases in sharp inequalities.",
    "identity": "You study sharp constants.", "instructions": "Test equality in each estimate.",
    "model": { "provider": "fixture-provider", "id": "fixture-model" },
    "thinkingLevel": "high", "cost": 2
  },
  { "action": "check", "romanName": "Iris" },
  { "action": "update", "romanName": "Iris", "expectedRevision": 1, "cost": 3 },
  { "action": "retire", "romanName": "Iris", "expectedRevision": 2 }
]
```

## T60 main_objective

[工具文案](objective.md#tool-objective) · 创建、修订、列出和读取课题

```json
[
  {
    "action": "create", "title": "Diameter and the Neumann spectral gap",
    "statement": "Is the first positive Neumann eigenvalue bounded away from zero over all bounded, connected Lipschitz domains of diameter one in the plane?"
  },
  {"action":"update","objectiveId":"obj-1","title":"Spectral gap without convexity"},
  {"action":"list"},
  {"action":"get","objectiveId":"obj-1"}
]
```

## T60 worker_objective

[工具文案](objective.md#tool-objective) · 读取本题和团队

```json
[
  {"action":"get"}
]
```

## T60 team

[工具文案](objective.md#tool-team) · Main 调度成员、指定 Leader 和单独指导

```json
[
  {"action":"status"},
  {"action":"assign","objectiveId":"obj-1","researchers":["Iris","Rose"],"leader":"Iris","individualGuidance":{"Rose":"Try joining two fixed planar domains by a narrowing passage."}},
  {"action":"transfer","researcher":"Rose","objectiveId":"obj-2","guidance":"Check the diameter after rescaling."},
  {"action":"withdraw","researcher":"Rose"},
  {"action":"disband","objectiveId":"obj-1"},
  {"action":"set_leader","objectiveId":"obj-1","leader":"Rose"},
  {"action":"guide","researcher":"Rose","guidance":"Estimate the energy in the neck."}
]
```

## T60 goal

[工具文案](objective.md#tool-goal) · Main 查看状态与结题，可合用多条已验结果

```json
[
  {"action":"status"},
  {"action":"complete","factIds":["7c5a91de8420b613","d0fb9ec26403982b"],"narrative":"The two verified results settle the cases with and without the origin, respectively."}
]
```

## T60 research_mode

[工具文案](objective.md#tool-research_mode) · Worker 待机或恢复，待机不退点

```json
[
  {"action":"standby","reason":"The slicing argument requires convexity. I have no replacement yet."},
  {"action":"resume"}
]
```

## T60 main_project_notes

[工具文案](objective.md#tool-project_notes) · 读取或整篇重写项目笔记

```json
[
  {"action":"read"},
  {"action":"write","content":"Two fixed lobes joined by a straight neck of unit length rule out a uniform Poincaré bound as the neck narrows. A linear transition between opposite constants costs energy proportional to the cross-sectional area, while the lobes keep the variance bounded below."}
]
```

## T60 worker_project_notes

[工具文案](objective.md#tool-project_notes) · 读取项目笔记

```json
[
  {"action":"read"}
]
```

## T60 main_objective_notes

[工具文案](objective.md#tool-objective_notes) · 按 `objectiveId` 读取课题笔记

```json
[
  {"objectiveId":"obj-1"}
]
```

## T60 worker_objective_notes

[工具文案](objective.md#tool-objective_notes) · 读取本题笔记

```json
[
  {"action":"read"}
]
```

## T60 leader_objective_notes

[工具文案](objective.md#tool-objective_notes) · 维护本题笔记，替代 `worker_objective_notes`

```json
[
  {"action":"read"},
  {"action":"write","content":"The convex case is settled. The bottleneck construction remains to be checked."},
  {"action":"edit","oldText":"The bottleneck construction remains to be checked.","newText":"The neck estimate now reduces to an energy bound."}
]
```

## T60 main_objective_memory

[工具文案](objective.md#tool-objective_memory) · 按 `objectiveId` 读取和搜索交流记录

```json
[
  {"action":"read","objectiveId":"obj-1"},
  {"action":"search","objectiveId":"obj-1","query":"neck"}
]
```

## T60 worker_objective_memory

[工具文案](objective.md#tool-objective_memory) · 读取、搜索和写入本题交流记录

```json
[
  {"action":"read"},
  {"action":"search","query":"neck"},
  {"action":"write","content":"Try opposite constants on the disks and a linear transition along the neck."}
]
```

## T60 objective_report

[工具文案](objective.md#tool-objective_report)

```json
[
  {"text":"Symmetry gives zero mean. We still need an energy estimate uniform under rescaling."}
]
```

## T60 main_fact_graph

[工具文案](objective.md#tool-fact_graph) · 查询证明依赖、切换活跃证明

```json
[
  {"action":"map","mode":"structure"},
  {"action":"dependencies","factId":"7c5a91de8420b613","depth":2},
  {"action":"dependents","factId":"7c5a91de8420b613"},
  {"action":"closure","factIds":["7c5a91de8420b613"],"mode":"full"},
  {"action":"frontier"},
  {"action":"diff","left":["7c5a91de8420b613"],"right":["d0fb9ec26403982b"]},
  {"action":"switch_proof","factId":"7c5a91de8420b613","proofId":"15b8dbcf533cf308"}
]
```

## T60 worker_fact_graph

[工具文案](objective.md#tool-fact_graph) · 只读查询证明依赖

```json
[
  {"action":"map","mode":"structure"},
  {"action":"dependencies","factId":"7c5a91de8420b613","depth":2},
  {"action":"dependents","factId":"7c5a91de8420b613"},
  {"action":"closure","factIds":["7c5a91de8420b613"],"mode":"full"},
  {"action":"frontier"},
  {"action":"diff","left":["7c5a91de8420b613"],"right":["d0fb9ec26403982b"]}
]
```

## T60 refiner_fact_graph

[工具文案](objective.md#tool-fact_graph) · 只读查询精炼范围内的证明依赖

```json
[
  {"action":"map","mode":"structure"},
  {"action":"dependencies","factId":"7c5a91de8420b613","depth":2},
  {"action":"dependents","factId":"7c5a91de8420b613"},
  {"action":"closure","factIds":["7c5a91de8420b613"],"mode":"full"},
  {"action":"frontier"},
  {"action":"diff","left":["7c5a91de8420b613"],"right":["d0fb9ec26403982b"]}
]
```

## T60 fact_prune

[工具文案](objective.md#tool-fact_prune)

```json
[
  {"action":"preview","factIds":["7c5a91de8420b613"]},
  {"action":"archive","factIds":["7c5a91de8420b613"],"reason":"The direct estimate no longer uses this lemma."},
  {"action":"restore","factIds":["7c5a91de8420b613"]},
  {"action":"search","query":"spectral gap"}
]
```

## T60 verifier_fact_get

[工具文案](objective.md#tool-verifier_fact_get)

Verifier 按编号读取已验命题正式陈述

```json
[
  {"factId":"d0fb9ec26403982b"}
]
```

## T61 math_evaluation

[Director 委派与查阅](objective.md#tool-math_evaluation)

```json
[
  {"action":"list","projectId":"project-example-001"},
  {"action":"assess","projectId":"project-example-001","startSeq":71,"endSeq":100},
  {"action":"assess","projectId":"project-example-001","startSeq":71},
  {"action":"status","projectId":"project-example-001","reportId":"report-00000000-0000-4000-8000-000000000001"},
  {"action":"read","projectId":"project-example-001","reportId":"report-00000000-0000-4000-8000-000000000001"}
]
```

## T61 evaluator_read

[原题与历史成果](objective.md#tool-evaluator_read)

```json
[
  {"action":"problem"},
  {"action":"base"},
  {"action":"range"},
  {"action":"range","startSeq":61,"endSeq":70},
  {"action":"fact_get","factId":"d0fb9ec26403982b","section":"proof","asOf":70}
]
```

## T61 evaluator_search

[历史检索](objective.md#tool-evaluator_search)

```json
[{"query":"boundary estimate","asOf":70}]
```

## T61 evaluator_graph

[历史依赖图](objective.md#tool-evaluator_graph)

```json
[
  {"action":"map","asOf":0},
  {"action":"frontier","asOf":70},
  {"action":"dependencies","factId":"d0fb9ec26403982b","depth":2},
  {"action":"dependents","factId":"d0fb9ec26403982b"},
  {"action":"closure","factIds":["7c5a91de8420b613"],"mode":"full"},
  {"action":"diff","left":["7c5a91de8420b613"],"right":["d0fb9ec26403982b"]}
]
```

## T61 evaluator_submit

[独立评估报告](objective.md#tool-evaluator_submit)

```json
[
  {"ghi":82,"baseline":"Only the interior estimate was known.","mathematicalGain":"The estimate now extends to the boundary.","representativeFactIds":["7c5a91de8420b613"],"rationale":"The trace bound settles the key boundary estimate. It still uses the existing method and leaves the range of solvable cases largely unchanged.","limitations":"The endpoint exponent remains open."}
]
```
