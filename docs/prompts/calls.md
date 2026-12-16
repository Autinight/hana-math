# 已注册入口的合成输入样本

[文案目录](README.md) · [何时给模型示例](examples.md) · [校验范围](checks.md) · [工具索引](catalog.md)

**仅供开发与审阅。** 每个数组元素是一项独立调用的参数，不传外层数组，各行无执行顺序。不同用例可复用合成编号，数学背景、身份、审批、材料与运行状态相互独立。此文件不随工具下发。不得把测试中的确认值、收件人、答案、判定或标识填到真实请求。

覆盖当前注册的 57 个入口、200 个 `action` 分支和 31 个无 `action` 的入口，共 257 个输入。空键按现有声明给出。示例验证输入形状，无法为某个项目实际存在、动作获权、数学正确或副作用作证。写操作、审批、独立判定、工具或配置调用均假定只在相应的合成前置条件下检查输入，不在用户项目上执行。

涉及旧槽位、旧等待、旧 `workers` 的对象只适用于相应兼容入口。新动作和分段字段另看[目标示例](examples.md#目标接口示意)。T02 与 T04 的当前项目按唯一绑定解析。工具名字链接到各自的文案与变体。

## T01 math_project

[工具文案](tools/project.md#t01-math_project) · 31 组

`start`、`worker_models` 仅为旧 Main 的兼容形状。`finalize` 没有 `factIds` 时只请求建议。`operator_save` 以已同意的偏好为前提。

```json
[
  {"action": "operator_read"},
  {"action": "operator_save", "answers": {"language": "English"}},
  {"action": "ipc_usage", "projectId": "project-example-001"},
  {"action": "set_max_rounds", "projectId": "project-example-001", "maxRounds": 6},
  {"action": "set_research_mode", "projectId": "project-example-001", "researchMode": "focused"},
  {"action": "configure_workers", "projectId": "project-example-001", "enabledWorkerIds": ["worker-1"]},
  {
    "action": "attach_reference",
    "projectId": "project-example-001",
    "referenceProjects": [{"projectId": "project-reference-002", "label": "Boundary estimates"}]
  },
  {
    "action": "detach_reference",
    "projectId": "project-example-001",
    "referenceProjectIds": ["project-reference-002"]
  },
  {
    "action": "create",
    "problem": "Prove that $\\sum_{k=1}^n(2k-1)=n^2$ for every integer $n\\geq 1$.",
    "startGoal": false
  },
  {"action": "resume_setup", "projectId": "project-example-001"},
  {"action": "list", "query": "boundary", "limit": 5},
  {"action": "status", "projectId": "project-example-001"},
  {"action": "start", "projectId": "project-example-001", "workerId": "worker-1"},
  {"action": "stop", "projectId": "project-example-001", "workerId": "worker-1"},
  {"action": "result", "projectId": "project-example-001", "limit": 10},
  {"action": "result", "projectId": "project-example-001", "factId": "d0fb9ec26403982b"},
  {"action": "graph", "projectId": "project-example-001"},
  {"action": "dashboard_snapshot", "projectId": "project-example-001"},
  {"action": "dashboard_overview", "projectId": "project-example-001"},
  {"action": "dashboard_follow", "projectId": "project-example-001"},
  {"action": "dashboard_unfollow", "projectId": "project-example-001"},
  {"action": "worker_models", "projectId": "project-example-001"},
  {"action": "doctor", "projectId": "project-example-001"},
  {"action": "recheck", "projectId": "project-example-001", "workerId": "worker-1", "runId": "run-example-001"},
  {"action": "reconcile_runs", "projectId": "project-example-001", "mode": "inspect"},
  {
    "action": "verification_reads",
    "projectId": "project-example-001",
    "runId": "run-example-001",
    "submissionId": "sub-example-001"
  },
  {"action": "finalize", "projectId": "project-example-001"},
  {"action": "summary", "projectId": "project-example-001", "language": "English"},
  {
    "action": "summary_status",
    "projectId": "project-example-001",
    "reportId": "report-4a8e5b63-0f2d-4b3f-a602-4102ac146523"
  },
  {
    "action": "summary_result",
    "projectId": "project-example-001",
    "reportId": "report-4a8e5b63-0f2d-4b3f-a602-4102ac146523"
  },
  {
    "action": "summary_stop",
    "projectId": "project-example-001",
    "reportId": "report-4a8e5b63-0f2d-4b3f-a602-4102ac146523"
  }
]
```

## T02 math_project_main

[工具文案](tools/control.md#t02-math_project_main) · 10 组

`start`、`worker_models` 以及含槽位的 `stop` 仅为兼容形状。`horizons_reply` 回答原请求。

```json
[
  {"action": "status"},
  {"action": "start", "workerId": "worker-1"},
  {"action": "stop", "workerId": "worker-1"},
  {"action": "worker_models"},
  {"action": "doctor"},
  {"action": "result", "factId": "d0fb9ec26403982b"},
  {"action": "horizons_search", "query": "outward conormal"},
  {
    "action": "horizons_nominate",
    "body": "Try writing $2k-1$ as the difference of consecutive squares.",
    "idempotencyKey": "nomination-1"
  },
  {"action": "horizons_reviews", "limit": 5},
  {
    "action": "horizons_reply",
    "requestId": "hd-1111111111111111111111111111111111111111111111111111111111111111",
    "body": "The origin case has been checked. The other case remains open."
  }
]
```

## T03 math_goal

[工具文案](tools/control.md#t03-math_goal) · 9 组

`start` 明示首次启动决定。`acknowledge`、`wait`、`continue_work`、`complete` 只保留旧 Main 的授权分支。

```json
[
  {"action": "start", "projectId": "project-example-001", "authorized": true},
  {"action": "resume", "projectId": "project-example-001"},
  {"action": "status", "projectId": "project-example-001"},
  {"action": "pause", "projectId": "project-example-001"},
  {"action": "stop", "projectId": "project-example-001"},
  {
    "action": "acknowledge",
    "projectId": "project-example-001",
    "goalId": "goal-example-001",
    "generation": 2,
    "controlAt": 1800000000000,
    "auditAt": 1800000000000
  },
  {"action": "wait", "projectId": "project-example-001", "goalId": "goal-example-001", "generation": 2},
  {"action": "continue_work", "projectId": "project-example-001", "goalId": "goal-example-001", "generation": 2},
  {
    "action": "complete",
    "projectId": "project-example-001",
    "goalId": "goal-example-001",
    "generation": 2,
    "factIds": ["d0fb9ec26403982b"]
  }
]
```

## T04 math_goal_main

[工具文案](tools/control.md#t04-math_goal_main) · 8 组

`wait`、`continue_work` 限旧流程。确认示例假设这两个精确时点均已实质审查。

```json
[
  {"action": "resume"},
  {"action": "status"},
  {"action": "pause"},
  {"action": "stop"},
  {
    "action": "acknowledge",
    "goalId": "goal-example-001",
    "generation": 2,
    "controlAt": 1800000000000,
    "auditAt": 1800000000000
  },
  {"action": "wait", "goalId": "goal-example-001", "generation": 2},
  {"action": "continue_work", "goalId": "goal-example-001", "generation": 2},
  {"action": "complete", "goalId": "goal-example-001", "generation": 2, "factIds": ["d0fb9ec26403982b"]}
]
```

## T05 math_assign

[工具文案](tools/control.md#t05-math_assign) · 2 组

第一项为旧持久派题，第二项为限时规划。普通新 Main 不挂载此工具。

```json
[
  {"task": "Prove that $\\sum_{k=1}^n(2k-1)=n^2$ for every integer $n\\geq 1$.", "workerId": "worker-1"},
  {"task": "Prove that $\\sum_{k=1}^n(2k-1)=n^2$ for every integer $n\\geq 1$."}
]
```

## T06 math_research

[工具文案](tools/study.md#t06-math_research) · 6 组

只有受权启动的合成限时项目才有 `run`。其余沿用各自原运行的发起会话。

```json
[
  {
    "action": "run",
    "problem": "Prove that $\\sum_{k=1}^n(2k-1)=n^2$ for every integer $n\\geq 1$.",
    "timeoutSeconds": 300
  },
  {"action": "status", "runId": "run-example-001"},
  {"action": "result", "runId": "run-example-001"},
  {"action": "stop", "runId": "run-example-001"},
  {"action": "setup_status", "runId": "run-example-001"},
  {"action": "set_tool_mode", "runId": "run-example-001", "role": "worker", "toolMode": "full"}
]
```

## T07 math_worker_context

[工具文案](tools/study.md#t07-math_worker_context) · 3 组

```json
[{"section": "assignment"}, {"section": "guidance"}, {"section": "glossary", "symbol": "L"}]
```

## T08 math_local_memory

[工具文案](tools/study.md#t08-math_local_memory) · 3 组

```json
[
  {"action": "read", "limit": 10, "offset": 0},
  {"action": "append", "text": "Try writing $2k-1$ as the difference of consecutive squares."},
  {"action": "search", "query": "squares"}
]
```

## T09 math_worker_handoff

[工具文案](tools/study.md#t09-math_worker_handoff) · 3 组

三种互斥的交卷情形。第一种假定对应命题已核验、登记、有效且确实覆盖局部目标。

```json
[
  {
    "status": "completed",
    "summary": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.",
    "fact_ids": ["d0fb9ec26403982b"]
  },
  {"status": "blocked", "summary": "The estimate at a point outside the surface still lacks a density argument."},
  {
    "status": "needs_split",
    "summary": "Treat $0\\in\\Sigma$ and $0\\notin\\Sigma$ separately. The density argument requires the former."
  }
]
```

## T10 math_verification_report

[工具文案](tools/study.md#t10-math_verification_report) · 2 组

两次独立候选核验的结构样本。不能向待判定会话提供带示范判词的输入。

```json
[
  {
    "verification_report": {
      "summary": "For each $1\\leq k\\leq n$, $2k-1=k^2-(k-1)^2$. Summing this identity cancels all intermediate squares, leaving $n^2-0^2=n^2$.",
      "critical_errors": [],
      "gaps": []
    },
    "verdict": "correct",
    "repair_hints": ""
  },
  {
    "verification_report": {
      "summary": "The proof requires $0\\in\\Sigma$.",
      "critical_errors": [],
      "gaps": [
        {
          "location": "First density estimate",
          "issue": "The argument has no lower density estimate when $0\\notin\\Sigma$.",
          "reason": "incomplete"
        }
      ]
    },
    "verdict": "wrong",
    "repair_hints": "Give a separate argument for $0\\notin\\Sigma$ or state the extra hypothesis."
  }
]
```

## T11 math_subgoal

[工具文案](tools/planning.md#t11-math_subgoal) · 14 组

下钻动作仅限持久父项目。合并示例的编号来自子图。

```json
[
  {"action": "create", "title": "Outward conormal", "description": "Determine the sign of the boundary term."},
  {"action": "update", "subgoalId": "sg-conormal", "title": "Boundary sign with outward conormal"},
  {"action": "solve", "subgoalId": "sg-conormal", "factIds": ["d0fb9ec26403982b"]},
  {
    "action": "abandon",
    "subgoalId": "sg-conormal",
    "reason": "This reduction is superseded by the direct estimate."
  },
  {"action": "reopen", "subgoalId": "sg-conormal", "reason": "The direct estimate needs the boundary sign."},
  {"action": "list", "status": "active"},
  {"action": "get", "subgoalId": "sg-conormal"},
  {"action": "delegate", "subgoalId": "sg-conormal"},
  {"action": "subproject_status", "subgoalId": "sg-conormal"},
  {
    "action": "subproject_message",
    "subgoalId": "sg-conormal",
    "message": "Keep the outward orientation throughout."
  },
  {"action": "subproject_extend", "subgoalId": "sg-conormal", "addAutomaticContinues": 2},
  {"action": "subproject_resume", "subgoalId": "sg-conormal"},
  {
    "action": "subproject_merge",
    "subgoalId": "sg-conormal",
    "factIds": ["7c5a91de8420b613"],
    "mode": "encapsulated"
  },
  {
    "action": "subproject_abort",
    "subgoalId": "sg-conormal",
    "outcome": "reclaim",
    "reason": "The remaining calculation is now local."
  }
]
```

## T12 math_subgoal_read

[工具文案](tools/planning.md#t12-math_subgoal_read) · 2 组

```json
[{"action": "list"}, {"action": "get", "subgoalId": "sg-conormal"}]
```

## T13 math_reference_read

[工具文案](tools/planning.md#t13-math_reference_read) · 9 组

各条指定同一个已获准的参考项目，不能跨项目照搬前件编号。

```json
[
  {"action": "list"},
  {"action": "docs", "projectId": "project-reference-002"},
  {"action": "fact_graph_map", "projectId": "project-reference-002"},
  {"action": "fact_search", "projectId": "project-reference-002", "query": "outward conormal"},
  {"action": "fact_get", "projectId": "project-reference-002", "factId": "d0fb9ec26403982b"},
  {"action": "graph_neighbors", "projectId": "project-reference-002", "anchorId": "d0fb9ec26403982b"},
  {"action": "gm_recent", "projectId": "project-reference-002"},
  {"action": "gm_search", "projectId": "project-reference-002", "query": "boundary term"},
  {"action": "gm_get", "projectId": "project-reference-002", "id": "2a761bc8de072930"}
]
```

## T14 math_explore

[工具文案](tools/planning.md#t14-math_explore) · 6 组

Explorer 专用追问与停止，不能拿来向 Worker 派工。

```json
[
  {
    "action": "spawn",
    "task": "For a compact surface $\\Sigma$ in the unit ball, can a density argument at the origin work when $0\\notin\\Sigma$?"
  },
  {
    "action": "reply",
    "exploreId": "exp-example-001",
    "task": "Which hypothesis supplies the positive distance in that case?"
  },
  {"action": "status", "exploreId": "exp-example-001"},
  {"action": "result", "exploreId": "exp-example-001"},
  {"action": "stop", "exploreId": "exp-example-001"},
  {"action": "list"}
]
```

## T15 search_arxiv_theorems

[工具文案](tools/planning.md#t15-search_arxiv_theorems) · 1 组

```json
[{"query": "free boundary minimal surface area bound", "num_results": 5}]
```

## T16 gm_add

[工具文案](tools/knowledge.md#t16-gm_add) · 2 组

第二个样本显式取消自动子目标关联。共享材料仍为工作笔记。

```json
[
  {"kind": "direction", "claim": "Try writing $2k-1$ as the difference of consecutive squares."},
  {
    "kind": "conclusion",
    "claim": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.",
    "evidence": "For each $1\\leq k\\leq n$, $2k-1=k^2-(k-1)^2$. Summing this identity cancels all intermediate squares, leaving $n^2-0^2=n^2$.",
    "links": {"subgoal": null}
  }
]
```

## T17 gm_search

[工具文案](tools/knowledge.md#t17-gm_search) · 1 组

```json
[{"query": "telescoping sum", "kinds": ["direction", "proof_attempt"]}]
```

## T18 gm_recent

[工具文案](tools/knowledge.md#t18-gm_recent) · 1 组

```json
[{"limit": 10}]
```

## T19 gm_get

[工具文案](tools/knowledge.md#t19-gm_get) · 1 组

```json
[{"id": "2a761bc8de072930"}]
```

## T20 fact_submit

[工具文案](tools/knowledge.md#t20-fact_submit) · 1 组

自足证明无直接前件。仅当用户自己的论证以此为目标时才有相应的数学内容。

```json
[
  {
    "statement": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.",
    "proof": "For each $1\\leq k\\leq n$, $2k-1=k^2-(k-1)^2$. Summing this identity cancels all intermediate squares, leaving $n^2-0^2=n^2$.",
    "predecessors": []
  }
]
```

## T21 fact_get

[工具文案](tools/knowledge.md#t21-fact_get) · 2 组

第二条是另一次长文请求的起始页，不能把 `start` 当作每次必填。

```json
[{"fact_id": "d0fb9ec26403982b"}, {"fact_id": "d0fb9ec26403982b", "cursor": "start"}]
```

## T22 fact_search

[工具文案](tools/knowledge.md#t22-fact_search) · 1 组

```json
[{"query": "outward conormal", "limit": 5}]
```

## T23 fact_graph_map

[工具文案](tools/graph.md#t23-fact_graph_map) · 1 组

```json
[{"include_solved_subgoals": false}]
```

## T24 graph_neighbors

[工具文案](tools/graph.md#t24-graph_neighbors) · 1 组

这是当前公开的邻域语法。新半径与方向见目标示例。

```json
[{"anchorId": "d0fb9ec26403982b", "depth": 1}]
```

## T25 fact_frontier

[工具文案](tools/graph.md#t25-fact_frontier) · 1 组

```json
[{"limit": 10}]
```

## T26 fact_closure

[工具文案](tools/graph.md#t26-fact_closure) · 1 组

```json
[{"fact_ids": ["d0fb9ec26403982b"]}]
```

## T27 fact_diff

[工具文案](tools/graph.md#t27-fact_diff) · 1 组

```json
[{"left": ["d0fb9ec26403982b"], "right": ["7c5a91de8420b613"]}]
```

## T28 fact_prune_preview

[工具文案](tools/graph.md#t28-fact_prune_preview) · 1 组

```json
[{"fact_ids": ["d0fb9ec26403982b"]}]
```

## T29 fact_prune

[工具文案](tools/graph.md#t29-fact_prune) · 1 组

```json
[{"fact_ids": ["d0fb9ec26403982b"], "reason": "The active argument now uses a separate direct estimate."}]
```

## T30 fact_pruned_search

[工具文案](tools/graph.md#t30-fact_pruned_search) · 1 组

```json
[{"query": "boundary term"}]
```

## T31 fact_unprune

[工具文案](tools/graph.md#t31-fact_unprune) · 1 组

```json
[{"fact_ids": ["d0fb9ec26403982b"], "reason": "The active proof again needs this boundary estimate."}]
```

## T32 fact_revoke

[工具文案](tools/graph.md#t32-fact_revoke) · 1 组

只有反例直接否定原陈述且已经核对其作用域时才考虑级联撤销。

```json
[
  {
    "fact_id": "d0fb9ec26403982b",
    "reason": "The statement asserts $x^2>x$ for every $x>0$, contradicted by $x=1$."
  }
]
```

## T33 math_proof_refinement

[工具文案](tools/refinement.md#t33-math_proof_refinement) · 18 组

计划、查询、分支写入和疑错决定分别由有权者发起，绝非一个角色的连续操作。

```json
[
  {
    "action": "plan_save",
    "projectId": "project-example-001",
    "baseArtifactId": "pa-0123456789ab",
    "name": "Direct bound",
    "objective": "Derive the same lower bound without invoking compactness.",
    "type": "bypass",
    "constraints": {
      "forbidFactIds": ["7c5a91de8420b613"],
      "startFactIds": null, "targetFactIds": null, "preserveFactIds": null, "allowFactIds": null,
      "preferredMethods": null, "excludedMethods": null
    },
    "taskBudget": {"maxWorkers": 2, "maxRounds": null, "maxFacts": null, "timeoutSeconds": null},
    "contentHash": null, "planId": null, "branchId": null, "taskId": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null, "outcome": null,
    "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "plan_get",
    "projectId": "project-example-001",
    "planId": "rp-7777777777777777777777777777777777777777777777777777777777777777",
    "baseArtifactId": null, "contentHash": null, "branchId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null, "outcome": null,
    "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "plan_start",
    "projectId": "project-example-001",
    "planId": "rp-7777777777777777777777777777777777777777777777777777777777777777",
    "baseArtifactId": null, "contentHash": null, "branchId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null, "outcome": null,
    "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "branch_list",
    "projectId": "project-example-001",
    "baseArtifactId": null, "contentHash": null, "planId": null, "branchId": null, "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null, "outcome": null,
    "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "branch_get",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "baseArtifactId": null, "contentHash": null, "planId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null, "outcome": null,
    "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "import_facts",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "taskId": "rt-0123456789ab",
    "factIds": ["d0fb9ec26403982b"],
    "reason": "The bound uses the signed conormal identity.",
    "baseArtifactId": null, "contentHash": null, "planId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "toStatus": null, "status": null, "handoff": null, "layer": null,
    "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null, "claim": null,
    "detail": null, "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null,
    "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null, "replacementMap": null,
    "commentary": null, "outcome": null, "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "task_create",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "type": "bypass",
    "objective": "Derive the same lower bound without invoking compactness.",
    "baseArtifactId": null, "contentHash": null, "planId": null, "taskId": null, "name": null, "constraints": null,
    "taskBudget": null, "factIds": null, "toStatus": null, "status": null, "reason": null, "handoff": null,
    "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null,
    "claim": null, "detail": null, "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null,
    "model": null, "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "outcome": null, "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "task_list",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "baseArtifactId": null, "contentHash": null, "planId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null, "outcome": null,
    "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "task_get",
    "projectId": "project-example-001",
    "taskId": "rt-0123456789ab",
    "baseArtifactId": null, "contentHash": null, "planId": null, "branchId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null, "outcome": null,
    "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "task_transition",
    "projectId": "project-example-001",
    "taskId": "rt-0123456789ab",
    "toStatus": "paused",
    "reason": "An assumption needs review.",
    "baseArtifactId": null, "contentHash": null, "planId": null, "branchId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "status": null, "handoff": null,
    "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null,
    "claim": null, "detail": null, "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null,
    "model": null, "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "outcome": null, "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "context_layer",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "taskId": "rt-0123456789ab",
    "layer": "L1",
    "baseArtifactId": null, "contentHash": null, "planId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null, "reason": null,
    "handoff": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null,
    "claim": null, "detail": null, "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null,
    "model": null, "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "outcome": null, "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "context_layer",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "layer": "L4",
    "query": "outward conormal",
    "searchKind": "facts",
    "baseArtifactId": null, "contentHash": null, "planId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "fields": null, "cursor": null, "limit": null, "kind": null, "claim": null,
    "detail": null, "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null,
    "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null, "replacementMap": null,
    "commentary": null, "outcome": null, "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "branch_memory_add",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "kind": "obstacle",
    "claim": "The sign of the boundary term still needs a proof.",
    "baseArtifactId": null, "contentHash": null, "planId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "detail": null, "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null,
    "model": null, "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "outcome": null, "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "run_worker",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "taskId": "rt-0123456789ab",
    "workerId": "worker-1",
    "workerTask": "Replace the sequential argument with a pointwise bound. Keep every boundary assumption.",
    "idempotencyKey": "branch-run-1",
    "baseArtifactId": null, "contentHash": null, "planId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null, "reason": null,
    "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "kind": null, "claim": null, "detail": null, "runId": null, "timeoutSeconds": null,
    "model": null, "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "stop_worker",
    "projectId": "project-example-001",
    "taskId": "rt-0123456789ab",
    "runId": "run-example-001",
    "baseArtifactId": null, "contentHash": null, "planId": null, "branchId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null, "workerTask": null,
    "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null, "targetStatement": null,
    "concludingFactId": null, "replacementMap": null, "commentary": null, "outcome": null, "confirmRevoke": null,
    "idempotencyKey": null
  },
  {
    "action": "prepare_review",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "taskId": "rt-0123456789ab",
    "factIds": ["d0fb9ec26403982b"],
    "commentary": "The proof now uses only the stated boundary hypotheses.",
    "baseArtifactId": null, "contentHash": null, "planId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "toStatus": null, "status": null, "reason": null, "handoff": null,
    "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null,
    "claim": null, "detail": null, "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null,
    "model": null, "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "outcome": null, "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "report_error",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "factIds": ["d0fb9ec26403982b"],
    "reason": "The integration by parts changes the boundary orientation without changing the sign.",
    "baseArtifactId": null, "contentHash": null, "planId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "toStatus": null, "status": null, "handoff": null,
    "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null,
    "claim": null, "detail": null, "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null,
    "model": null, "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "outcome": null, "confirmRevoke": null, "idempotencyKey": null
  },
  {
    "action": "resolve_error",
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "outcome": "no_error",
    "reason": "Independent review located the compensating sign in the normal convention.",
    "baseArtifactId": null, "contentHash": null, "planId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "confirmRevoke": null, "idempotencyKey": null
  }
]
```

## T34 math_paper

[工具文案](tools/manuscript.md#t34-math_paper) · 13 组

`authorize_proposal` 和 `reject_proposal` 是两项独立决定。授权示例以对指定提案和基线已明确同意为前提。

```json
[
  {
    "action": "list_sources",
    "projectId": null, "includeSubprojects": null, "paperId": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null, "baseArtifactId": null,
    "branchName": null, "reason": null, "theme": null, "revisionScope": null, "instructions": null, "version": null,
    "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null, "cursor": null,
    "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "inspect_source",
    "projectId": "project-example-001",
    "includeSubprojects": null, "paperId": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null, "baseArtifactId": null,
    "branchName": null, "reason": null, "theme": null, "revisionScope": null, "instructions": null, "version": null,
    "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null, "cursor": null,
    "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "role_status",
    "projectId": null, "includeSubprojects": null, "paperId": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null, "baseArtifactId": null,
    "branchName": null, "reason": null, "theme": null, "revisionScope": null, "instructions": null, "version": null,
    "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null, "cursor": null,
    "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "create",
    "sources": [
      {
        "projectId": "project-example-001",
        "artifactId": "pa-0123456789ab",
        "headlineFactIds": ["d0fb9ec26403982b"],
        "artifactContentHash": null, "label": null
      }
    ],
    "autoDraft": false,
    "idempotencyKey": "paper-1",
    "projectId": null, "includeSubprojects": null, "paperId": null, "title": null, "brief": null,
    "proposalId": null, "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null,
    "theme": null, "revisionScope": null, "instructions": null, "version": null, "includeArchived": null,
    "archived": null, "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null,
    "confirmMicroEdit": null
  },
  {
    "action": "resume",
    "paperId": "paper-example-001",
    "projectId": null, "includeSubprojects": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null, "baseArtifactId": null,
    "branchName": null, "reason": null, "theme": null, "revisionScope": null, "instructions": null, "version": null,
    "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null, "cursor": null,
    "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "polish",
    "paperId": "paper-example-001",
    "theme": "prose",
    "revisionScope": "prose_only",
    "instructions": "Clarify the transition into the boundary estimate.",
    "projectId": null, "includeSubprojects": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null, "baseArtifactId": null,
    "branchName": null, "reason": null, "version": null, "includeArchived": null, "archived": null, "query": null,
    "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "list",
    "projectId": null, "includeSubprojects": null, "paperId": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null, "baseArtifactId": null,
    "branchName": null, "reason": null, "theme": null, "revisionScope": null, "instructions": null, "version": null,
    "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null, "cursor": null,
    "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "status",
    "paperId": "paper-example-001",
    "projectId": null, "includeSubprojects": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null, "baseArtifactId": null,
    "branchName": null, "reason": null, "theme": null, "revisionScope": null, "instructions": null, "version": null,
    "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null, "cursor": null,
    "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "deliver",
    "paperId": "paper-example-001",
    "version": "v2",
    "revisionScope": "prose_only",
    "projectId": null, "includeSubprojects": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null, "baseArtifactId": null,
    "branchName": null, "reason": null, "theme": null, "instructions": null, "includeArchived": null,
    "archived": null, "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null,
    "confirmMicroEdit": null
  },
  {
    "action": "archive",
    "paperId": "paper-example-001",
    "archived": true,
    "projectId": null, "includeSubprojects": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null, "baseArtifactId": null,
    "branchName": null, "reason": null, "theme": null, "revisionScope": null, "instructions": null, "version": null,
    "includeArchived": null, "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null,
    "confirmMicroEdit": null
  },
  {
    "action": "list_proposals",
    "paperId": "paper-example-001",
    "projectId": null, "includeSubprojects": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null, "baseArtifactId": null,
    "branchName": null, "reason": null, "theme": null, "revisionScope": null, "instructions": null, "version": null,
    "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null, "cursor": null,
    "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "authorize_proposal",
    "paperId": "paper-example-001",
    "proposalId": "prop-0123456789ab",
    "authorized": true,
    "baseArtifactId": "pa-0123456789ab",
    "projectId": null, "includeSubprojects": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "reject_proposal",
    "paperId": "paper-example-001",
    "proposalId": "prop-0123456789ab",
    "reason": "The present proof already isolates the dependence.",
    "projectId": null, "includeSubprojects": null, "title": null, "brief": null, "autoDraft": null,
    "idempotencyKey": null, "sources": null, "authorized": null, "baseArtifactId": null, "branchName": null,
    "theme": null, "revisionScope": null, "instructions": null, "version": null, "includeArchived": null,
    "archived": null, "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null,
    "confirmMicroEdit": null
  }
]
```

## T35 paper_source_graph

[工具文案](tools/manuscript.md#t35-paper_source_graph) · 6 组

`skeleton` 指论文来源闭包，其余以已挂载项目为界。

```json
[
  {
    "action": "skeleton",
    "projectId": null, "factId": null, "factIds": null, "query": null, "anchorId": null, "depth": null,
    "limit": null, "includeSolvedSubgoals": null, "includeFolded": null, "includeVerified": null,
    "expandEncapsulated": null
  },
  {
    "action": "map",
    "projectId": "project-example-001",
    "factId": null, "factIds": null, "query": null, "anchorId": null, "depth": null, "limit": null,
    "includeSolvedSubgoals": null, "includeFolded": null, "includeVerified": null, "expandEncapsulated": null
  },
  {
    "action": "get",
    "projectId": "project-example-001",
    "factId": "d0fb9ec26403982b",
    "factIds": null, "query": null, "anchorId": null, "depth": null, "limit": null, "includeSolvedSubgoals": null,
    "includeFolded": null, "includeVerified": null, "expandEncapsulated": null
  },
  {
    "action": "batch_get",
    "projectId": "project-example-001",
    "factIds": ["d0fb9ec26403982b", "7c5a91de8420b613"],
    "factId": null, "query": null, "anchorId": null, "depth": null, "limit": null, "includeSolvedSubgoals": null,
    "includeFolded": null, "includeVerified": null, "expandEncapsulated": null
  },
  {
    "action": "search",
    "projectId": "project-example-001",
    "query": "boundary term",
    "factId": null, "factIds": null, "anchorId": null, "depth": null, "limit": null, "includeSolvedSubgoals": null,
    "includeFolded": null, "includeVerified": null, "expandEncapsulated": null
  },
  {
    "action": "neighbors",
    "projectId": "project-example-001",
    "anchorId": "d0fb9ec26403982b",
    "depth": 1,
    "factId": null, "factIds": null, "query": null, "limit": null, "includeSolvedSubgoals": null,
    "includeFolded": null, "includeVerified": null, "expandEncapsulated": null
  }
]
```

## T36 paper_source_memory

[工具文案](tools/manuscript.md#t36-paper_source_memory) · 6 组

```json
[
  {
    "action": "gm_recent",
    "projectId": "project-example-001",
    "query": null, "id": null, "kinds": null, "author": null, "subgoal": null, "subgoalId": null, "status": null,
    "beforeId": null, "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  },
  {
    "action": "gm_search",
    "projectId": "project-example-001",
    "query": "boundary term",
    "id": null, "kinds": null, "author": null, "subgoal": null, "subgoalId": null, "status": null, "beforeId": null,
    "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  },
  {
    "action": "gm_get",
    "projectId": "project-example-001",
    "id": "2a761bc8de072930",
    "query": null, "kinds": null, "author": null, "subgoal": null, "subgoalId": null, "status": null,
    "beforeId": null, "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  },
  {
    "action": "glossary",
    "projectId": "project-example-001",
    "query": null, "id": null, "kinds": null, "author": null, "subgoal": null, "subgoalId": null, "status": null,
    "beforeId": null, "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  },
  {
    "action": "subgoals",
    "projectId": "project-example-001",
    "subgoalId": "sg-conormal",
    "query": null, "id": null, "kinds": null, "author": null, "subgoal": null, "status": null, "beforeId": null,
    "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  },
  {
    "action": "project_docs",
    "projectId": "project-example-001",
    "query": null, "id": null, "kinds": null, "author": null, "subgoal": null, "subgoalId": null, "status": null,
    "beforeId": null, "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  }
]
```

## T37 paper_file

[工具文案](tools/manuscript.md#t37-paper_file) · 5 组

`write` 的两份样本分别给 Editor 和 Reader，`patch` 的正文改动给 Writer。

```json
[
  {
    "action": "list",
    "dir": "versions/v1/manuscript",
    "path": null, "content": null, "oldText": null, "newText": null, "startLine": null, "endLine": null,
    "lineNumbers": null
  },
  {
    "action": "read",
    "path": "versions/v1/manuscript/sections/boundary.tex",
    "startLine": 1,
    "endLine": 15,
    "lineNumbers": true,
    "dir": null, "content": null, "oldText": null, "newText": null
  },
  {
    "action": "write",
    "path": "OUTLINE.md",
    "content": "# Argument\n\nFirst prove the sign lemma, then integrate the main inequality.",
    "dir": null, "oldText": null, "newText": null, "startLine": null, "endLine": null, "lineNumbers": null
  },
  {
    "action": "patch",
    "path": "versions/v1/manuscript/sections/boundary.tex",
    "oldText": "the conormal",
    "newText": "the outward conormal",
    "dir": null, "content": null, "startLine": null, "endLine": null, "lineNumbers": null
  },
  {
    "action": "write",
    "path": "versions/v1/reviews/diagnosis-delivery-v1.json",
    "content": "{\"mode\":\"delivery-checkup\",\"summary\":\"The sign convention is stated where needed.\",\"issues\":[],\"untouchedSections\":[\"Boundary estimate\"]}",
    "dir": null, "oldText": null, "newText": null, "startLine": null, "endLine": null, "lineNumbers": null
  }
]
```

## T38 paper_compile

[工具文案](tools/manuscript.md#t38-paper_compile) · 1 组

```json
[{"version": "v1"}]
```

## T39 paper_review_submit

[工具文案](tools/review.md#t39-paper_review_submit) · 2 组

一份首审与具备独立复核证据的再审。二者必须来自受审版本的独立 Referee。

```json
[
  {
    "round": 1,
    "verdict": "major-revision",
    "summary": "The sign claim still needs justification.",
    "issues": [
      {
        "id": "REF-1",
        "severity": "must-fix",
        "category": "math-gap",
        "location": {
          "file": "sections/boundary.tex",
          "startLine": 14,
          "quote": "The boundary term is nonnegative.",
          "endLine": null, "label": null
        },
        "problem": "The outward orientation does not determine the sign of the integrand.",
        "suggestion": "Evaluate the integrand with the boundary condition in force.",
        "isSourceGraphGap": null
      }
    ],
    "resolutions": null
  },
  {
    "round": 2,
    "verdict": "accept",
    "summary": "The boundary condition now makes the integrand a square. The main bound follows by integration.",
    "issues": [],
    "resolutions": [
      {
        "issueId": "REF-1",
        "status": "resolved",
        "note": "The displayed identity before the integral supplies the missing inequality."
      }
    ]
  }
]
```

## T40 paper_ledger_update

[工具文案](tools/review.md#t40-paper_ledger_update) · 3 组

写前自足、修订补查和指出问题的审计是三组不同场景，不能从其排列推断同一论文的状态。

```json
[
  {
    "stage": "pre_draft",
    "entries": [],
    "noExternalRefsNeeded": true,
    "round": null, "auditVerdict": null, "auditSummary": null, "auditIssues": null
  },
  {
    "stage": "revision",
    "entries": [
      {
        "key": "BoundaryNote",
        "role": "prior_result",
        "status": "unverified",
        "motivation": "Check the related estimate.",
        "verifiedNote": "Only the title is available. No mathematical claim has been verified.",
        "title": null, "authors": null, "year": null, "venue": null, "arxiv": null, "doi": null,
        "verificationNote": null, "sourceUrl": null, "correctedBibtex": null
      }
    ],
    "round": null, "noExternalRefsNeeded": null, "auditVerdict": null, "auditSummary": null, "auditIssues": null
  },
  {
    "stage": "audit",
    "round": 1,
    "auditVerdict": "issues-found",
    "auditSummary": "The boundary estimate could not be checked against the source.",
    "auditIssues": [
      {
        "key": "BoundaryNote",
        "severity": "must-fix",
        "file": "sections/boundary.tex",
        "problem": "The available source does not establish the attributed inequality.",
        "quote": null, "suggestion": null
      }
    ],
    "entries": [],
    "noExternalRefsNeeded": null
  }
]
```

## T41 paper_dispatch

[工具文案](tools/review.md#t41-paper_dispatch) · 10 组

批量项共用外层版本，提案只存档。修订以已有授权为前提。

```json
[
  {
    "action": "dispatch",
    "role": "writer",
    "task": "Prove the boundary sign lemma using the stated normal convention.",
    "section": "Boundary estimate",
    "factIds": ["d0fb9ec26403982b"],
    "files": ["versions/v1/manuscript/sections/boundary.tex"],
    "runId": null, "theme": null, "revisionScope": null, "instructions": null, "stage": null, "mode": null,
    "version": null, "round": null, "authorResponse": null, "parallelGroup": null, "sourceProjectId": null,
    "sourceArtifactId": null, "changeCategory": null, "targetFactIds": null, "motivation": null,
    "candidateArgument": null, "affectedSections": null, "idempotencyKey": null, "suggestedScope": null,
    "items": null
  },
  {
    "action": "dispatch",
    "role": "citation",
    "task": "Identify the first publication of the estimate.",
    "stage": "pre_draft",
    "runId": null, "theme": null, "revisionScope": null, "instructions": null, "mode": null, "version": null,
    "section": null, "factIds": null, "files": null, "round": null, "authorResponse": null, "parallelGroup": null,
    "sourceProjectId": null, "sourceArtifactId": null, "changeCategory": null, "targetFactIds": null,
    "motivation": null, "candidateArgument": null, "affectedSections": null, "idempotencyKey": null,
    "suggestedScope": null, "items": null
  },
  {
    "action": "dispatch",
    "role": "reader",
    "task": "Check the transition from the reduction to the boundary statement.",
    "mode": "skeleton-check",
    "runId": null, "theme": null, "revisionScope": null, "instructions": null, "stage": null, "version": null,
    "section": null, "factIds": null, "files": null, "round": null, "authorResponse": null, "parallelGroup": null,
    "sourceProjectId": null, "sourceArtifactId": null, "changeCategory": null, "targetFactIds": null,
    "motivation": null, "candidateArgument": null, "affectedSections": null, "idempotencyKey": null,
    "suggestedScope": null, "items": null
  },
  {
    "action": "dispatch",
    "version": "v1",
    "items": [
      {
        "role": "referee",
        "task": "Assess the mathematical argument as written.",
        "round": 1,
        "stage": null, "mode": null, "section": null, "factIds": null, "files": null, "authorResponse": null
      },
      {
        "role": "citation",
        "task": "Check every attribution against its source.",
        "stage": "audit",
        "round": 1,
        "mode": null, "section": null, "factIds": null, "files": null, "authorResponse": null
      }
    ],
    "runId": null, "theme": null, "revisionScope": null, "instructions": null, "role": null, "task": null,
    "stage": null, "mode": null, "section": null, "factIds": null, "files": null, "round": null,
    "authorResponse": null, "parallelGroup": null, "sourceProjectId": null, "sourceArtifactId": null,
    "changeCategory": null, "targetFactIds": null, "motivation": null, "candidateArgument": null,
    "affectedSections": null, "idempotencyKey": null, "suggestedScope": null
  },
  {
    "action": "status",
    "runId": "prun-5d9d991e-8e6",
    "theme": null, "revisionScope": null, "instructions": null, "role": null, "task": null, "stage": null,
    "mode": null, "version": null, "section": null, "factIds": null, "files": null, "round": null,
    "authorResponse": null, "parallelGroup": null, "sourceProjectId": null, "sourceArtifactId": null,
    "changeCategory": null, "targetFactIds": null, "motivation": null, "candidateArgument": null,
    "affectedSections": null, "idempotencyKey": null, "suggestedScope": null, "items": null
  },
  {
    "action": "result",
    "runId": "prun-5d9d991e-8e6",
    "theme": null, "revisionScope": null, "instructions": null, "role": null, "task": null, "stage": null,
    "mode": null, "version": null, "section": null, "factIds": null, "files": null, "round": null,
    "authorResponse": null, "parallelGroup": null, "sourceProjectId": null, "sourceArtifactId": null,
    "changeCategory": null, "targetFactIds": null, "motivation": null, "candidateArgument": null,
    "affectedSections": null, "idempotencyKey": null, "suggestedScope": null, "items": null
  },
  {
    "action": "stop",
    "runId": "prun-5d9d991e-8e6",
    "theme": null, "revisionScope": null, "instructions": null, "role": null, "task": null, "stage": null,
    "mode": null, "version": null, "section": null, "factIds": null, "files": null, "round": null,
    "authorResponse": null, "parallelGroup": null, "sourceProjectId": null, "sourceArtifactId": null,
    "changeCategory": null, "targetFactIds": null, "motivation": null, "candidateArgument": null,
    "affectedSections": null, "idempotencyKey": null, "suggestedScope": null, "items": null
  },
  {
    "action": "start_polish",
    "theme": "structure",
    "revisionScope": "math",
    "instructions": "Reorder the estimates by logical dependence.",
    "runId": null, "role": null, "task": null, "stage": null, "mode": null, "version": null, "section": null,
    "factIds": null, "files": null, "round": null, "authorResponse": null, "parallelGroup": null,
    "sourceProjectId": null, "sourceArtifactId": null, "changeCategory": null, "targetFactIds": null,
    "motivation": null, "candidateArgument": null, "affectedSections": null, "idempotencyKey": null,
    "suggestedScope": null, "items": null
  },
  {
    "action": "propose_refinement",
    "sourceProjectId": "project-example-001",
    "sourceArtifactId": "pa-0123456789ab",
    "targetFactIds": ["d0fb9ec26403982b"],
    "motivation": "The current proof assumes compactness.",
    "candidateArgument": "Seek a pointwise lower bound by completing the square in the boundary integrand. The remaining question is its sign.",
    "changeCategory": "eliminate_lemma",
    "suggestedScope": {
      "taskType": "bypass",
      "forbidFactIds": ["7c5a91de8420b613"],
      "preserveFactIds": null, "preferredMethods": null, "excludedMethods": null, "objective": null
    },
    "idempotencyKey": "proposal-1",
    "runId": null, "theme": null, "revisionScope": null, "instructions": null, "role": null, "task": null,
    "stage": null, "mode": null, "version": null, "section": null, "factIds": null, "files": null, "round": null,
    "authorResponse": null, "parallelGroup": null, "affectedSections": null, "items": null
  },
  {
    "action": "list_proposals",
    "runId": null, "theme": null, "revisionScope": null, "instructions": null, "role": null, "task": null,
    "stage": null, "mode": null, "version": null, "section": null, "factIds": null, "files": null, "round": null,
    "authorResponse": null, "parallelGroup": null, "sourceProjectId": null, "sourceArtifactId": null,
    "changeCategory": null, "targetFactIds": null, "motivation": null, "candidateArgument": null,
    "affectedSections": null, "idempotencyKey": null, "suggestedScope": null, "items": null
  }
]
```

## T42 paper_deliver

[工具文案](tools/review.md#t42-paper_deliver) · 3 组

三条分别表示初稿或数学检查、引文修订与纯文字修订。

```json
[
  {
    "version": "v1",
    "revisionScope": "math",
    "waiveIssues": null, "confirmMicroEdit": null, "staleDiffSummary": null
  },
  {
    "version": "v2",
    "revisionScope": "citation_only",
    "waiveIssues": null, "confirmMicroEdit": null, "staleDiffSummary": null
  },
  {
    "version": "v2",
    "revisionScope": "prose_only",
    "waiveIssues": null, "confirmMicroEdit": null, "staleDiffSummary": null
  }
]
```

## T43 start_refinement

[工具文案](tools/proof.md#t43-start_refinement) · 1 组

```json
[
  {
    "projectId": "project-example-001",
    "baseArtifactId": "pa-0123456789ab",
    "objective": "Derive the same lower bound without invoking compactness.",
    "type": "bypass",
    "idempotencyKey": "direct-1",
    "workerTask": null, "detail": null
  }
]
```

## T44 submit_refinement_review

[工具文案](tools/proof.md#t44-submit_refinement_review) · 1 组

```json
[
  {
    "projectId": "project-example-001",
    "branchId": "rb-0123456789ab",
    "taskId": "rt-0123456789ab",
    "candidateRootFactIds": ["d0fb9ec26403982b"],
    "replacementMap": [
      {
        "oldFactId": "7c5a91de8420b613",
        "newFactId": "d0fb9ec26403982b",
        "relation": "exact",
        "newAssumptions": null, "assumptionsConfirmed": null, "downstreamRebuiltFactIds": null, "note": null
      }
    ],
    "concludingFactId": null, "detail": null
  }
]
```

## T45 create_paper_from_artifact

[工具文案](tools/proof.md#t45-create_paper_from_artifact) · 1 组

```json
[
  {
    "projectId": "project-example-001",
    "artifactId": "pa-0123456789ab",
    "autoDraft": false,
    "idempotencyKey": "paper-pin-1",
    "title": null, "brief": null, "detail": null
  }
]
```

## T46 fork_project_from_proof

[工具文案](tools/proof.md#t46-fork_project_from_proof) · 2 组

新题与旧题换代分开。第二条仅在明确同意冻结旧代后才可能成立。

```json
[
  {
    "sourceProjectId": "project-example-001",
    "mode": "derive_new_goal",
    "sourceArtifactId": "pa-0123456789ab",
    "newProblem": "Under the same assumptions, characterize the equality cases.",
    "startGoal": false,
    "idempotencyKey": "equality-1",
    "sourceBranchId": null, "seedRootFactIds": null, "title": null, "confirmSupersede": null, "detail": null
  },
  {
    "sourceProjectId": "project-example-001",
    "mode": "supersede_goal",
    "sourceBranchId": "rb-0123456789ab",
    "seedRootFactIds": ["d0fb9ec26403982b"],
    "confirmSupersede": true,
    "startGoal": false,
    "idempotencyKey": "continuation-1",
    "sourceArtifactId": null, "title": null, "newProblem": null, "detail": null
  }
]
```

## T47 manage_proof_artifact

[工具文案](tools/proof.md#t47-manage_proof_artifact) · 5 组

单根已结题例与独立成果例互相独立。切换族指针需另获确认。

```json
[
  {
    "action": "list",
    "projectId": "project-example-001",
    "artifactId": null, "rootFactIds": null, "artifactKind": null, "targetStatement": null, "title": null,
    "concludingFactId": null, "artifactFamilyId": null, "setCanonical": null, "target": null, "confirm": null,
    "detail": null
  },
  {
    "action": "get",
    "projectId": "project-example-001",
    "artifactId": "pa-0123456789ab",
    "detail": "full",
    "rootFactIds": null, "artifactKind": null, "targetStatement": null, "title": null, "concludingFactId": null,
    "artifactFamilyId": null, "setCanonical": null, "target": null, "confirm": null
  },
  {
    "action": "extract",
    "projectId": "project-example-001",
    "rootFactIds": ["d0fb9ec26403982b"],
    "artifactKind": "goal_proof",
    "targetStatement": null,
    "setCanonical": false,
    "artifactId": null, "title": null, "concludingFactId": null, "artifactFamilyId": null, "target": null,
    "confirm": null, "detail": null
  },
  {
    "action": "extract",
    "projectId": "project-example-001",
    "rootFactIds": ["7c5a91de8420b613"],
    "artifactKind": "independent_result",
    "targetStatement": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.",
    "setCanonical": false,
    "artifactId": null, "title": null, "concludingFactId": null, "artifactFamilyId": null, "target": null,
    "confirm": null, "detail": null
  },
  {
    "action": "restore",
    "projectId": "project-example-001",
    "artifactId": "pa-0123456789ab",
    "target": "family",
    "confirm": true,
    "rootFactIds": null, "artifactKind": null, "targetStatement": null, "title": null, "concludingFactId": null,
    "artifactFamilyId": null, "setCanonical": null, "detail": null
  }
]
```

## T48 decide_refinement_review

[工具文案](tools/proof.md#t48-decide_refinement_review) · 5 组

五个决定互斥。两种发布都在项目内建立证明版本，与论文发表无关。

```json
[
  {
    "projectId": "project-example-001",
    "taskId": "rt-0123456789ab",
    "decision": "merge_promote",
    "reviewId": "rev-0123456789ab",
    "confirm": true,
    "reviewDigest": null, "promoteCanonical": null, "reason": null, "detail": null
  },
  {
    "projectId": "project-example-001",
    "taskId": "rt-0123456789ab",
    "decision": "save_alternative",
    "reviewId": "rev-0123456789ab",
    "confirm": true,
    "reviewDigest": null, "promoteCanonical": null, "reason": null, "detail": null
  },
  {
    "projectId": "project-example-001",
    "taskId": "rt-0123456789ab",
    "decision": "continue",
    "reason": "Check the endpoint with a vanishing boundary term.",
    "reviewId": null, "reviewDigest": null, "promoteCanonical": null, "confirm": null, "detail": null
  },
  {
    "projectId": "project-example-001",
    "taskId": "rt-0123456789ab",
    "decision": "pause",
    "reviewId": null, "reviewDigest": null, "promoteCanonical": null, "confirm": null, "reason": null,
    "detail": null
  },
  {
    "projectId": "project-example-001",
    "taskId": "rt-0123456789ab",
    "decision": "abandon",
    "confirm": true,
    "reviewId": null, "reviewDigest": null, "promoteCanonical": null, "reason": null, "detail": null
  }
]
```

## T49 math_horizons

[工具文案](tools/horizons.md#t49-math_horizons) · 3 组

```json
[
  {
    "action": "search",
    "kind": "inspiration",
    "query": "telescoping",
    "inspirationId": null, "aspirationId": null, "nominationId": null, "candidateGoalId": null, "offset": null,
    "limit": null, "relatedTo": null, "originProjectId": null, "nominationStatus": null
  },
  {
    "action": "get",
    "inspirationId": "inspiration-11111111111111111111111111111111",
    "aspirationId": null, "nominationId": null, "candidateGoalId": null, "kind": null, "query": null,
    "offset": null, "limit": null, "relatedTo": null, "originProjectId": null, "nominationStatus": null
  },
  {
    "action": "alerts",
    "inspirationId": null, "aspirationId": null, "nominationId": null, "candidateGoalId": null, "kind": null,
    "query": null, "offset": null, "limit": null, "relatedTo": null, "originProjectId": null,
    "nominationStatus": null
  }
]
```

## T50 math_horizons_write

[工具文案](tools/horizons.md#t50-math_horizons_write) · 5 组

主张是正文中的精确片段。两个引用样例分别对应单一事实和指定版本。

```json
[
  {
    "action": "create",
    "kind": "inspiration",
    "body": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.",
    "claims": [
      {
        "statement": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.",
        "proofs": [
          {
            "projectId": "project-example-001",
            "factId": "d0fb9ec26403982b",
            "artifactId": null, "contentHash": null
          }
        ]
      }
    ],
    "idempotencyKey": "idea-1",
    "inspirationId": null, "aspirationId": null, "source": null, "shared": null, "originProjectId": null,
    "reviewId": null, "expectedVersion": null, "reason": null, "note": null, "candidateGoalId": null, "type": null,
    "scope": null, "claimIndexes": null
  },
  {
    "action": "revise",
    "inspirationId": "inspiration-11111111111111111111111111111111",
    "body": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$. Try writing $2k-1$ as the difference of consecutive squares.",
    "expectedVersion": 1,
    "reason": "Add the method.",
    "shared": true,
    "claims": [
      {
        "statement": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.",
        "proofs": [
          {
            "projectId": "project-example-001",
            "factId": "d0fb9ec26403982b",
            "artifactId": "pa-0123456789ab",
            "contentHash": "3333333333333333333333333333333333333333333333333333333333333333"
          }
        ]
      }
    ],
    "idempotencyKey": "idea-2",
    "aspirationId": null, "kind": null, "source": null, "originProjectId": null, "reviewId": null, "note": null,
    "candidateGoalId": null, "type": null, "scope": null, "claimIndexes": null
  },
  {
    "action": "annotate",
    "inspirationId": "inspiration-11111111111111111111111111111111",
    "expectedVersion": 2,
    "type": "investigation",
    "body": "All intermediate terms cancel.",
    "scope": "Finite sums with $n\\geq 1$.",
    "source": "A direct expansion of the differences.",
    "claimIndexes": [0],
    "idempotencyKey": "annotation-1",
    "aspirationId": null, "kind": null, "shared": null, "claims": null, "originProjectId": null, "reviewId": null,
    "reason": null, "note": null, "candidateGoalId": null
  },
  {
    "action": "link",
    "inspirationId": "inspiration-11111111111111111111111111111111",
    "aspirationId": "aspiration-22222222222222222222222222222222",
    "idempotencyKey": "link-1",
    "kind": null, "body": null, "source": null, "shared": null, "claims": null, "originProjectId": null,
    "reviewId": null, "expectedVersion": null, "reason": null, "note": null, "candidateGoalId": null, "type": null,
    "scope": null, "claimIndexes": null
  },
  {
    "action": "unlink",
    "inspirationId": "inspiration-11111111111111111111111111111111",
    "aspirationId": "aspiration-22222222222222222222222222222222",
    "idempotencyKey": "unlink-1",
    "kind": null, "body": null, "source": null, "shared": null, "claims": null, "originProjectId": null,
    "reviewId": null, "expectedVersion": null, "reason": null, "note": null, "candidateGoalId": null, "type": null,
    "scope": null, "claimIndexes": null
  }
]
```

## T51 math_horizons_curate

[工具文案](tools/horizons.md#t51-math_horizons_curate) · 3 组

```json
[
  {
    "action": "review",
    "nominationId": "nomination-33333333333333333333333333333333",
    "expectedVersion": 1,
    "decision": "Merged",
    "inspirationId": "inspiration-11111111111111111111111111111111",
    "expectedInspirationVersion": 2,
    "reason": "Both records identify the same cancellation.",
    "idempotencyKey": "merge-idea-1",
    "candidateGoalId": null, "status": null, "body": null, "sourceInspirationIds": null,
    "sourceAspirationIds": null
  },
  {
    "action": "candidate",
    "body": "Which integer-valued polynomials are differences of consecutive values of an integer-valued polynomial?",
    "reason": "The square identity provides a first example.",
    "sourceInspirationIds": ["inspiration-11111111111111111111111111111111"],
    "idempotencyKey": "candidate-1",
    "nominationId": null, "inspirationId": null, "candidateGoalId": null, "status": null, "decision": null,
    "expectedVersion": null, "expectedInspirationVersion": null, "sourceAspirationIds": null
  },
  {
    "action": "revise_candidate",
    "candidateGoalId": "candidate-44444444444444444444444444444444",
    "body": "For which $p\\in\\mathbb Z[x]$ does a polynomial $q\\in\\mathbb Z[x]$ satisfy $p(x)=q(x)-q(x-1)$?",
    "reason": "Specify the coefficient ring.",
    "status": "open",
    "expectedVersion": 1,
    "idempotencyKey": "candidate-2",
    "nominationId": null, "inspirationId": null, "decision": null, "expectedInspirationVersion": null,
    "sourceInspirationIds": null, "sourceAspirationIds": null
  }
]
```

## T52 math_horizons_sources

[工具文案](tools/horizons.md#t52-math_horizons_sources) · 7 组

```json
[
  {
    "action": "list_reviews",
    "projectId": "project-example-001",
    "reviewId": null, "offset": null, "limit": null, "artifactId": null, "contentHash": null, "factId": null,
    "inspirationId": null, "idempotencyKey": null, "contributionId": null, "decision": null, "reason": null,
    "projectIds": null, "query": null
  },
  {
    "action": "read_review",
    "projectId": "project-example-001",
    "reviewId": "dr-0123456789ab",
    "offset": null, "limit": null, "artifactId": null, "contentHash": null, "factId": null, "inspirationId": null,
    "idempotencyKey": null, "contributionId": null, "decision": null, "reason": null, "projectIds": null,
    "query": null
  },
  {
    "action": "search_sources",
    "query": "finite differences",
    "projectId": null, "reviewId": null, "offset": null, "limit": null, "artifactId": null, "contentHash": null,
    "factId": null, "inspirationId": null, "idempotencyKey": null, "contributionId": null, "decision": null,
    "reason": null, "projectIds": null
  },
  {
    "action": "locate",
    "projectId": "project-example-001",
    "reviewId": null, "offset": null, "limit": null, "artifactId": null, "contentHash": null, "factId": null,
    "inspirationId": null, "idempotencyKey": null, "contributionId": null, "decision": null, "reason": null,
    "projectIds": null, "query": null
  },
  {
    "action": "decide_contribution",
    "projectId": "project-example-001",
    "reviewId": "dr-0123456789ab",
    "contributionId": "hc-2222222222222222222222222222222222222222222222222222222222222222",
    "decision": "recorded",
    "reason": "The resulting idea records the cancellation identity.",
    "inspirationId": "inspiration-11111111111111111111111111111111",
    "idempotencyKey": "contribution-1",
    "offset": null, "limit": null, "artifactId": null, "contentHash": null, "factId": null, "projectIds": null,
    "query": null
  },
  {
    "action": "check_fact",
    "projectId": "project-example-001",
    "factId": "d0fb9ec26403982b",
    "reviewId": null, "offset": null, "limit": null, "artifactId": null, "contentHash": null, "inspirationId": null,
    "idempotencyKey": null, "contributionId": null, "decision": null, "reason": null, "projectIds": null,
    "query": null
  },
  {
    "action": "check_artifact",
    "projectId": "project-example-001",
    "artifactId": "pa-0123456789ab",
    "contentHash": "3333333333333333333333333333333333333333333333333333333333333333",
    "reviewId": null, "offset": null, "limit": null, "factId": null, "inspirationId": null, "idempotencyKey": null,
    "contributionId": null, "decision": null, "reason": null, "projectIds": null, "query": null
  }
]
```

## T53 math_horizons_dialogue

[工具文案](tools/horizons.md#t53-math_horizons_dialogue) · 2 组

第一条只讨论。第二条由原发起人从原会话取答复。

```json
[
  {
    "action": "ask",
    "projectId": "project-example-001",
    "body": "Which endpoint still needs a proof?",
    "mode": "discussion",
    "idempotencyKey": "question-1",
    "requestId": null
  },
  {
    "action": "check",
    "requestId": "hd-1111111111111111111111111111111111111111111111111111111111111111",
    "projectId": null, "mode": null, "body": null, "idempotencyKey": null
  }
]
```

## T54 math_horizons_handoff

[工具文案](tools/horizons.md#t54-math_horizons_handoff) · 6 组

两种准备方式互斥，沿用当前兼容项目的槽位数量。`start` 是另一次授权动作。

```json
[
  {
    "action": "prepare",
    "candidateGoalId": "candidate-44444444444444444444444444444444",
    "expectedVersion": 2,
    "mode": "create",
    "workers": 2,
    "referenceProjectIds": ["project-reference-002"],
    "idempotencyKey": "handoff-1",
    "handoffId": null, "projectId": null, "sourceProjectId": null, "sourceArtifactId": null, "contentHash": null
  },
  {
    "action": "prepare",
    "candidateGoalId": "candidate-44444444444444444444444444444444",
    "expectedVersion": 2,
    "mode": "derive_new_goal",
    "workers": 2,
    "sourceProjectId": "project-example-001",
    "sourceArtifactId": "pa-0123456789ab",
    "contentHash": "3333333333333333333333333333333333333333333333333333333333333333",
    "idempotencyKey": "handoff-2",
    "handoffId": null, "projectId": null, "referenceProjectIds": null
  },
  {
    "action": "execute",
    "handoffId": "handoff-55555555555555555555555555555555",
    "candidateGoalId": null, "expectedVersion": null, "projectId": null, "sourceProjectId": null, "mode": null,
    "sourceArtifactId": null, "contentHash": null, "idempotencyKey": null, "workers": null,
    "referenceProjectIds": null
  },
  {
    "action": "check",
    "handoffId": "handoff-55555555555555555555555555555555",
    "candidateGoalId": null, "expectedVersion": null, "projectId": null, "sourceProjectId": null, "mode": null,
    "sourceArtifactId": null, "contentHash": null, "idempotencyKey": null, "workers": null,
    "referenceProjectIds": null
  },
  {
    "action": "start",
    "handoffId": "handoff-55555555555555555555555555555555",
    "candidateGoalId": null, "expectedVersion": null, "projectId": null, "sourceProjectId": null, "mode": null,
    "sourceArtifactId": null, "contentHash": null, "idempotencyKey": null, "workers": null,
    "referenceProjectIds": null
  },
  {
    "action": "links",
    "candidateGoalId": "candidate-44444444444444444444444444444444",
    "expectedVersion": null, "handoffId": null, "projectId": null, "sourceProjectId": null, "mode": null,
    "sourceArtifactId": null, "contentHash": null, "idempotencyKey": null, "workers": null,
    "referenceProjectIds": null
  }
]
```

## T55 math_context

[工具文案](tools/settings.md#t55-math_context) · 9 组

探针需要模型调用授权，样本本身没有授予权限。

```json
[
  {"action": "status"},
  {"action": "role_status", "role": "worker"},
  {"action": "core_check"},
  {
    "action": "prepare",
    "problem": "Synthetic read test only.",
    "operatorProfile": "Use the supplied test material only.",
    "workerTask": "Read the diagnostic sample."
  },
  {"action": "inspect", "projectId": "project-example-001"},
  {"action": "probe", "projectId": "project-example-001", "role": "worker"},
  {"action": "probe_status", "probeId": "probe-example-001"},
  {"action": "probe_stop", "probeId": "probe-example-001"},
  {"action": "tool_metrics", "tool": "fact_get", "sinceMs": 3600000, "limit": 10}
]
```

## T56 math_settings

[工具文案](tools/settings.md#t56-math_settings) · 10 组

角色修订、Director 代次和会话附件分别取自匹配的合成回执，不能混用。恢复假设已有可信文件且目标为空。

```json
[
  {
    "action": "get",
    "agentId": null, "expectedRevision": null, "roleId": null, "revision": null, "changes": null,
    "compilerPath": null, "fileId": null
  },
  {
    "action": "bind_director",
    "agentId": "example-advisor",
    "expectedRevision": 3,
    "roleId": null, "revision": null, "changes": null, "compilerPath": null, "fileId": null
  },
  {
    "action": "unbind_director",
    "expectedRevision": 4,
    "agentId": null, "roleId": null, "revision": null, "changes": null, "compilerPath": null, "fileId": null
  },
  {
    "action": "get_role",
    "roleId": "explorer",
    "agentId": null, "expectedRevision": null, "revision": null, "changes": null, "compilerPath": null,
    "fileId": null
  },
  {
    "action": "save_role",
    "roleId": "explorer",
    "revision": "1111111111111111111111111111111111111111111111111111111111111111",
    "changes": {
      "thinkingLevel": "",
      "name": null, "latinName": null, "avatarFileId": null, "model": null, "identity": null, "agentsMd": null
    },
    "agentId": null, "expectedRevision": null, "compilerPath": null, "fileId": null
  },
  {
    "action": "get_tex",
    "agentId": null, "expectedRevision": null, "roleId": null, "revision": null, "changes": null,
    "compilerPath": null, "fileId": null
  },
  {
    "action": "save_tex",
    "compilerPath": "",
    "agentId": null, "expectedRevision": null, "roleId": null, "revision": null, "changes": null, "fileId": null
  },
  {
    "action": "test_tex",
    "agentId": null, "expectedRevision": null, "roleId": null, "revision": null, "changes": null,
    "compilerPath": null, "fileId": null
  },
  {
    "action": "backup",
    "agentId": null, "expectedRevision": null, "roleId": null, "revision": null, "changes": null,
    "compilerPath": null, "fileId": null
  },
  {
    "action": "restore",
    "fileId": "file-example-001",
    "agentId": null, "expectedRevision": null, "roleId": null, "revision": null, "changes": null,
    "compilerPath": null
  }
]
```

## T57 math_dashboard_view

[工具文案](tools/settings.md#t57-math_dashboard_view) · 2 组

预览已注册，两个例子分别使用当时同页提供的完整描述符。

```json
[
  {
    "action": "bind",
    "projectId": "project-example-001",
    "documentId": "doc-example",
    "clientId": "client-example",
    "viewId": "view-example",
    "expectedRevision": 2
  },
  {
    "action": "unbind",
    "projectId": "project-example-001",
    "documentId": "doc-example",
    "clientId": "client-example",
    "viewId": "view-example",
    "expectedRevision": 2
  }
]
```
