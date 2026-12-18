# 已注册入口的合成输入样本

[文案目录](README.md) · [何时给模型示例](examples.md) · [校验范围](checks.md) · [工具索引](catalog.md)

**仅供开发与审阅。** 每个数组元素是一项独立调用的参数，不传外层数组，各行无执行顺序。不同用例可复用合成编号，数学背景、身份、审批、材料与运行状态相互独立。此文件不随工具下发。不得把测试中的确认值、收件人、答案、判定或标识填到真实请求。

覆盖具备文档能力时的 81 个注册入口、288 个 `action` 分支和 38 个无 `action` 的入口，共 361 个输入。空键按现有声明给出。示例验证输入形状，无法为某个项目实际存在、动作获权、数学正确或副作用作证。写操作、审批、独立判定、工具或配置调用均假定只在相应的合成前置条件下检查输入，不在用户项目上执行。

同一 T 编号下的多份声明按收件人选用。旧槽位和等待仅用于兼容项目。带指令和凭据的示例见[实际调用方式](examples.md#目标接口示意)。T02、T04 及绑定的 T33 通过会话取得项目号。严格结构保留声明要求的空键。

## T01 math_project

[工具文案](tools/project.md#t01-math_project) · 29 组

外部助手的项目管理。按人停止或复核需项目号与获准罗马名。`finalize` 省略 `factIds` 仅请求建议。`operator_save` 以前置同意为准。

```json
[
  {"action": "operator_read"},
  {"action": "operator_save", "answers": {"language": "English"}},
  {"action": "ipc_usage", "projectId": "project-example-001"},
  {"action": "set_max_rounds", "maxRounds": 6, "projectId": "project-example-001"},
  {"action": "set_research_mode", "researchMode": "focused", "projectId": "project-example-001"},
  {
    "action": "attach_reference",
    "referenceProjects": [{"projectId": "project-reference-002", "label": "Boundary estimates"}],
    "projectId": "project-example-001"
  },
  {"action": "detach_reference", "referenceProjectIds": ["project-reference-002"], "projectId": "project-example-001"},
  {"action": "create", "problem": "Prove that $\\sum_{k=1}^n(2k-1)=n^2$ for every integer $n\\geq 1$.", "startGoal": false},
  {"action": "resume_setup", "projectId": "project-example-001"},
  {"action": "list", "limit": 5, "query": "boundary"},
  {"action": "status", "projectId": "project-example-001"},
  {"action": "stop", "researcher": "Iris", "projectId": "project-example-001"},
  {"action": "result", "projectId": "project-example-001", "limit": 10},
  {"action": "result", "projectId": "project-example-001", "factId": "d0fb9ec26403982b"},
  {"action": "graph", "projectId": "project-example-001"},
  {"action": "dashboard_snapshot", "projectId": "project-example-001"},
  {"action": "dashboard_overview", "projectId": "project-example-001"},
  {"action": "dashboard_follow", "projectId": "project-example-001"},
  {"action": "dashboard_unfollow", "projectId": "project-example-001"},
  {"action": "doctor", "projectId": "project-example-001"},
  {"action": "recheck", "researcher": "Iris", "projectId": "project-example-001", "runId": "run-example-001"},
  {"action": "reconcile_runs", "projectId": "project-example-001", "mode": "inspect"},
  {
    "action": "verification_reads", "projectId": "project-example-001", "runId": "run-example-001",
    "submissionId": "sub-example-001"
  },
  {"action": "finalize", "projectId": "project-example-001"},
  {"action": "summary", "projectId": "project-example-001", "language": "English"},
  {"action": "summary_status", "projectId": "project-example-001", "reportId": "report-4a8e5b63-0f2d-4b3f-a602-4102ac146523"},
  {"action": "summary_result", "projectId": "project-example-001", "reportId": "report-4a8e5b63-0f2d-4b3f-a602-4102ac146523"},
  {"action": "summary_stop", "projectId": "project-example-001", "reportId": "report-4a8e5b63-0f2d-4b3f-a602-4102ac146523"},
  {
    "action": "create", "problem": "Prove $x^2\\geq 0$ for every real $x$.", "researchers": ["Iris", "Rowan"],
    "capacity": 3, "startGoal": false
  }
]
```

## T01 math_legacy_workers

[工具文案](tools/project.md#t01-math_project) · 3 组

旧项目外部槽位配置、单人停止和复核，项目号必填。

```json
[
  {"action": "configure_workers", "enabledWorkerIds": ["worker-1"], "projectId": "project-example-001"},
  {"action": "stop", "projectId": "project-example-001", "workerId": "worker-1"},
  {"action": "recheck", "projectId": "project-example-001", "workerId": "worker-1", "runId": "run-example-001"}
]
```

## T02 math_project_main

[工具文案](tools/control.md#t02-math_project_main) · 10 组

旧持久 Main 的六个项目动作和四个视野动作。项目号可由唯一绑定给出。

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
    "action": "horizons_nominate", "body": "Try writing $2k-1$ as the difference of consecutive squares.",
    "idempotencyKey": "nomination-1"
  },
  {"action": "horizons_reviews", "limit": 5},
  {
    "action": "horizons_reply", "body": "The origin case has been checked. The other case remains open.",
    "requestId": "hd-1111111111111111111111111111111111111111111111111111111111111111"
  }
]
```

## T02 math_team_main

[工具文案](tools/control.md#t02-math_project_main) · 12 组

`status` 返回可用的 `decision`、`stopDecision` 与 `stopAllDecision`。将对应值放入 `decision`。每项代表独立现场，旧凭据不能复用于新委托。

```json
[
  {"action": "status"},
  {
    "action": "spawn", "researcher": "Iris", "decision": "d11111111111111111111",
    "task": "For every integer $n\\geq 1$, prove that $\\sum_{k=1}^n(2k-1)=n^2$. Give an argument that also covers $n=1$."
  },
  {
    "action": "steer", "researcher": "Iris", "decision": "d22222222222222222222",
    "guidance": "Try comparing $k^2$ with $(k-1)^2$ before summing."
  },
  {
    "action": "steer", "researcher": "Iris", "decision": "d33333333333333333333",
    "task": "For an integer $n\\geq 1$, prove that $\\sum_{k=1}^n k^3=(n(n+1)/2)^2$. State and justify any identity you use.",
    "reassign": true
  },
  {"action": "stop", "researcher": "Iris", "decision": "d44444444444444444444"},
  {"action": "stop", "decision": "d55555555555555555555", "all": true},
  {"action": "doctor"},
  {"action": "result", "factId": "d0fb9ec26403982b"},
  {"action": "horizons_search", "query": "outward conormal"},
  {
    "action": "horizons_nominate", "body": "Try writing $2k-1$ as the difference of consecutive squares.",
    "idempotencyKey": "nomination-1"
  },
  {"action": "horizons_reviews", "limit": 5},
  {
    "action": "horizons_reply", "body": "The origin case has been checked. The other case remains open.",
    "requestId": "hd-1111111111111111111111111111111111111111111111111111111111111111"
  }
]
```

## T03 math_goal

[工具文案](tools/control.md#t03-math_goal) · 5 组

外部助手的五个动作。`start` 需要明确授权，切换 Main 和续行授权分别处理。

```json
[
  {"action": "start", "projectId": "project-example-001", "authorized": true},
  {"action": "resume", "projectId": "project-example-001"},
  {"action": "status", "projectId": "project-example-001"},
  {"action": "pause", "projectId": "project-example-001"},
  {"action": "stop", "projectId": "project-example-001"}
]
```

## T04 math_goal_main

[工具文案](tools/control.md#t04-math_goal_main) · 8 组

旧持久 Main 的控制动作。审查和完成须用当前 Goal 的原始代次，不能用状态查询的结果替补过期确认。

```json
[
  {"action": "resume"},
  {"action": "status"},
  {"action": "pause"},
  {"action": "stop"},
  {"action": "acknowledge", "goalId": "goal-example-001", "generation": 2, "controlAt": 1800000000000, "auditAt": 1800000000000},
  {"action": "wait", "goalId": "goal-example-001", "generation": 2},
  {"action": "continue_work", "goalId": "goal-example-001", "generation": 2},
  {"action": "complete", "goalId": "goal-example-001", "generation": 2, "factIds": ["d0fb9ec26403982b"]}
]
```

## T04 math_team_goal

[工具文案](tools/control.md#t04-math_goal_main) · 6 组

新 Main 按双 Beat 逐点确认，静候由调度器处理。

```json
[
  {"action": "resume"},
  {"action": "status"},
  {"action": "pause"},
  {"action": "stop"},
  {"action": "acknowledge", "goalId": "goal-example-001", "generation": 2, "controlAt": 1800000000000, "auditAt": 1800000000000},
  {"action": "complete", "goalId": "goal-example-001", "generation": 2, "factIds": ["d0fb9ec26403982b"]}
]
```

## T05 math_assign

[工具文案](tools/control.md#t05-math_assign) · 1 组

旧持久 Main 保存委托。实际启动仍需另行选择槽位。

```json
[
  {"task": "Prove that $\\sum_{k=1}^n(2k-1)=n^2$ for every integer $n\\geq 1$.", "workerId": "worker-1"}
]
```

## T05 math_timed_assign

[工具文案](tools/control.md#t05-math_assign) · 1 组

限时规划轮，仅收一份完整任务。

```json
[
  {"task": "Prove that $\\sum_{k=1}^n(2k-1)=n^2$ for every integer $n\\geq 1$."}
]
```

## T06 math_research

[工具文案](tools/study.md#t06-math_research) · 6 组

只有受权启动的合成限时项目才有 `run`。其余沿用各自原运行的发起会话。

```json
[
  {"action": "run", "problem": "Prove that $\\sum_{k=1}^n(2k-1)=n^2$ for every integer $n\\geq 1$.", "timeoutSeconds": 300},
  {"action": "status", "runId": "run-example-001"},
  {"action": "result", "runId": "run-example-001"},
  {"action": "stop", "runId": "run-example-001"},
  {"action": "setup_status", "runId": "run-example-001"},
  {"action": "set_tool_mode", "runId": "run-example-001", "role": "worker", "toolMode": "full"}
]
```

## T07 math_worker_context

[工具文案](tools/study.md#t07-math_worker_context) · 4 组

普通 Worker 按需核对当前委托、指导、术语或指定候选的核验意见。

```json
[
  {"section": "assignment"},
  {"section": "guidance"},
  {"section": "glossary", "symbol": "L"},
  {"submissionId": "submission-00112233-4455-6677-8899-aabbccddeeff", "section": "review"}
]
```

## T07 math_branch_context

[工具文案](tools/study.md#t07-math_worker_context) · 3 组

精炼 Worker 的任务、核验意见和术语，无普通题指导。

```json
[
  {"section": "assignment"},
  {"section": "glossary", "symbol": "L"},
  {"submissionId": "submission-00112233-4455-6677-8899-aabbccddeeff", "section": "review"}
]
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

## T08 math_timed_memory

[工具文案](tools/study.md#t08-math_local_memory) · 3 组

限时 Worker 本次运行的笔记。

```json
[
  {"action": "read", "limit": 10, "offset": 0},
  {"action": "append", "text": "Try writing $2k-1$ as the difference of consecutive squares."},
  {"action": "search", "query": "squares"}
]
```

## T08 math_branch_memory

[工具文案](tools/study.md#t08-math_local_memory) · 3 组

精炼 Worker 当前委托内的笔记。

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
  {"status": "completed", "summary": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.", "fact_ids": ["d0fb9ec26403982b"]},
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
    "verification_report": {"summary": "For each $1\\leq k\\leq n$, $2k-1=k^2-(k-1)^2$. Summing this identity cancels all intermediate squares, leaving $n^2-0^2=n^2$.", "critical_errors": [], "gaps": []},
    "verdict": "correct", "repair_hints": ""
  },
  {
    "verification_report": {"summary": "The proof requires $0\\in\\Sigma$.", "critical_errors": [], "gaps": [{"location": "First density estimate", "issue": "The argument has no lower density estimate when $0\\notin\\Sigma$.", "reason": "incomplete"}]},
    "verdict": "wrong",
    "repair_hints": "Give a separate argument for $0\\notin\\Sigma$ or state the extra hypothesis."
  }
]
```

## T10 math_coverage_report

[工具文案](tools/study.md#t10-math_verification_report) · 2 组

独立覆盖核验，仅核对交付结论与原目标。

```json
[
  {
    "verification_report": {"summary": "The conclusion proves the requested inequality for every real number.", "critical_errors": [], "gaps": []},
    "verdict": "correct", "repair_hints": ""
  },
  {
    "verification_report": {"summary": "The conclusion treats positive inputs only. The requested statement includes zero.", "critical_errors": [], "gaps": [{"location": "Conclusion", "issue": "The case $x=0$ is missing.", "reason": "incomplete"}]},
    "verdict": "wrong", "repair_hints": "Prove the missing case $x=0$ under the original hypotheses."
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
  {"action": "abandon", "subgoalId": "sg-conormal", "reason": "This reduction is superseded by the direct estimate."},
  {"action": "reopen", "subgoalId": "sg-conormal", "reason": "The direct estimate needs the boundary sign."},
  {"action": "list", "status": "active"},
  {"action": "get", "subgoalId": "sg-conormal"},
  {"action": "delegate", "subgoalId": "sg-conormal"},
  {"action": "subproject_status", "subgoalId": "sg-conormal"},
  {"action": "subproject_message", "subgoalId": "sg-conormal", "message": "Keep the outward orientation throughout."},
  {"action": "subproject_extend", "subgoalId": "sg-conormal", "addAutomaticContinues": 2},
  {"action": "subproject_resume", "subgoalId": "sg-conormal"},
  {"action": "subproject_merge", "subgoalId": "sg-conormal", "factIds": ["7c5a91de8420b613"], "mode": "encapsulated"},
  {
    "action": "subproject_abort", "subgoalId": "sg-conormal", "reason": "The remaining calculation is now local.",
    "outcome": "reclaim"
  }
]
```

## T11 math_team_subgoal

[工具文案](tools/planning.md#t11-math_subgoal) · 14 组

新父题授权子集，父子共用点数。

```json
[
  {"action": "create", "title": "Outward conormal", "description": "Determine the sign of the boundary term."},
  {"action": "update", "subgoalId": "sg-conormal", "title": "Boundary sign with outward conormal"},
  {"action": "solve", "subgoalId": "sg-conormal", "factIds": ["d0fb9ec26403982b"]},
  {"action": "abandon", "subgoalId": "sg-conormal", "reason": "This reduction is superseded by the direct estimate."},
  {"action": "reopen", "subgoalId": "sg-conormal", "reason": "The direct estimate needs the boundary sign."},
  {"action": "list", "status": "active"},
  {"action": "get", "subgoalId": "sg-conormal"},
  {"action": "delegate", "subgoalId": "sg-conormal", "researchers": ["Iris"]},
  {"action": "subproject_status", "subgoalId": "sg-conormal"},
  {"action": "subproject_message", "subgoalId": "sg-conormal", "message": "Keep the outward orientation throughout."},
  {"action": "subproject_extend", "subgoalId": "sg-conormal", "addAutomaticContinues": 2},
  {"action": "subproject_resume", "subgoalId": "sg-conormal"},
  {"action": "subproject_merge", "subgoalId": "sg-conormal", "factIds": ["7c5a91de8420b613"], "mode": "encapsulated"},
  {
    "action": "subproject_abort", "subgoalId": "sg-conormal", "reason": "The remaining calculation is now local.",
    "outcome": "reclaim"
  }
]
```

## T11 math_child_subgoal

[工具文案](tools/planning.md#t11-math_subgoal) · 7 组

持久子题本地管理，不开放孙级。

```json
[
  {"action": "create", "title": "Outward conormal", "description": "Determine the sign of the boundary term."},
  {"action": "update", "subgoalId": "sg-conormal", "title": "Boundary sign with outward conormal"},
  {"action": "solve", "subgoalId": "sg-conormal", "factIds": ["d0fb9ec26403982b"]},
  {"action": "abandon", "subgoalId": "sg-conormal", "reason": "This reduction is superseded by the direct estimate."},
  {"action": "reopen", "subgoalId": "sg-conormal", "reason": "The direct estimate needs the boundary sign."},
  {"action": "list", "status": "active"},
  {"action": "get", "subgoalId": "sg-conormal"}
]
```

## T11 math_timed_subgoal

[工具文案](tools/planning.md#t11-math_subgoal) · 7 组

限时研究本地管理，没有委派。

```json
[
  {"action": "create", "title": "Outward conormal", "description": "Determine the sign of the boundary term."},
  {"action": "update", "subgoalId": "sg-conormal", "title": "Boundary sign with outward conormal"},
  {"action": "solve", "subgoalId": "sg-conormal", "factIds": ["d0fb9ec26403982b"]},
  {"action": "abandon", "subgoalId": "sg-conormal", "reason": "This reduction is superseded by the direct estimate."},
  {"action": "reopen", "subgoalId": "sg-conormal", "reason": "The direct estimate needs the boundary sign."},
  {"action": "list", "status": "active"},
  {"action": "get", "subgoalId": "sg-conormal"}
]
```

## T12 math_subgoal_read

[工具文案](tools/planning.md#t12-math_subgoal_read) · 2 组

```json
[
  {"action": "list"},
  {"action": "get", "subgoalId": "sg-conormal"}
]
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
  {"action": "reply", "exploreId": "exp-example-001", "task": "Which hypothesis supplies the positive distance in that case?"},
  {"action": "status", "exploreId": "exp-example-001"},
  {"action": "result", "exploreId": "exp-example-001"},
  {"action": "stop", "exploreId": "exp-example-001"},
  {"action": "list"}
]
```

## T14 math_team_explore

[工具文案](tools/planning.md#t14-math_explore) · 6 组

新 Main 的只读咨询，不传模型覆盖。

```json
[
  {
    "action": "spawn",
    "task": "For a compact surface $\\Sigma$ in the unit ball, can a density argument at the origin work when $0\\notin\\Sigma$?"
  },
  {"action": "reply", "exploreId": "exp-example-001", "task": "Which hypothesis supplies the positive distance in that case?"},
  {"action": "status", "exploreId": "exp-example-001"},
  {"action": "result", "exploreId": "exp-example-001"},
  {"action": "stop", "exploreId": "exp-example-001"},
  {"action": "list"}
]
```

## T15 search_arxiv_theorems

[工具文案](tools/planning.md#t15-search_arxiv_theorems) · 1 组

```json
[
  {"query": "A compact free boundary minimal surface $\\Sigma$ in the Euclidean unit ball $B^3$ satisfies $\\operatorname{Area}(\\Sigma) \\ge \\pi$.", "num_results": 5}
]
```

## T16 gm_add

[工具文案](tools/knowledge.md#t16-gm_add) · 2 组

第二个样本显式取消自动子目标关联。共享材料仍为工作笔记。

```json
[
  {"kind": "direction", "claim": "Try writing $2k-1$ as the difference of consecutive squares."},
  {
    "kind": "conclusion", "claim": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.",
    "evidence": "For each $1\\leq k\\leq n$, $2k-1=k^2-(k-1)^2$. Summing this identity cancels all intermediate squares, leaving $n^2-0^2=n^2$.",
    "links": {"subgoal": null}
  }
]
```

## T17 gm_search

[工具文案](tools/knowledge.md#t17-gm_search) · 1 组

```json
[
  {"query": "telescoping sum", "kinds": ["direction", "proof_attempt"]}
]
```

## T18 gm_recent

[工具文案](tools/knowledge.md#t18-gm_recent) · 1 组

```json
[
  {"limit": 10}
]
```

## T19 gm_get

[工具文案](tools/knowledge.md#t19-gm_get) · 1 组

```json
[
  {"id": "2a761bc8de072930"}
]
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

## T20 branch_fact_submit

[工具文案](tools/knowledge.md#t20-fact_submit) · 1 组

精炼 Worker 提交分支证明，仅引用分支可见前件。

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
[
  {"fact_id": "d0fb9ec26403982b"},
  {"fact_id": "d0fb9ec26403982b", "cursor": "start"}
]
```

## T22 fact_search

[工具文案](tools/knowledge.md#t22-fact_search) · 1 组

```json
[
  {"query": "outward conormal", "limit": 5}
]
```

## T23 fact_graph_map

[工具文案](tools/graph.md#t23-fact_graph_map) · 1 组

```json
[
  {"include_solved_subgoals": false}
]
```

## T23 branch_fact_graph_map

[工具文案](tools/graph.md#t23-fact_graph_map) · 2 组

精炼 Worker 只见可读分支的事实图。

```json
[
  {"mode": "structure"},
  {"mode": "full"}
]
```

## T24 graph_neighbors

[工具文案](tools/graph.md#t24-graph_neighbors) · 1 组

这是当前公开的邻域语法。新半径与方向见目标示例。

```json
[
  {"anchorId": "d0fb9ec26403982b", "depth": 1}
]
```

## T24 branch_graph_neighbors

[工具文案](tools/graph.md#t24-graph_neighbors) · 1 组

精炼 Worker 只从分支 Fact 查证明关系。

```json
[
  {"anchorId": "7c5a91de8420b613", "depth": 3, "view": "dependencies"}
]
```

## T25 fact_frontier

[工具文案](tools/graph.md#t25-fact_frontier) · 1 组

```json
[
  {"limit": 10}
]
```

## T26 fact_closure

[工具文案](tools/graph.md#t26-fact_closure) · 1 组

```json
[
  {"fact_ids": ["d0fb9ec26403982b"]}
]
```

## T27 fact_diff

[工具文案](tools/graph.md#t27-fact_diff) · 1 组

```json
[
  {"left": ["d0fb9ec26403982b"], "right": ["7c5a91de8420b613"]}
]
```

## T28 fact_prune_preview

[工具文案](tools/graph.md#t28-fact_prune_preview) · 1 组

```json
[
  {"fact_ids": ["d0fb9ec26403982b"]}
]
```

## T29 fact_prune

[工具文案](tools/graph.md#t29-fact_prune) · 1 组

```json
[
  {"fact_ids": ["d0fb9ec26403982b"], "reason": "The active argument now uses a separate direct estimate."}
]
```

## T30 fact_pruned_search

[工具文案](tools/graph.md#t30-fact_pruned_search) · 1 组

```json
[
  {"query": "boundary term"}
]
```

## T31 fact_unprune

[工具文案](tools/graph.md#t31-fact_unprune) · 1 组

```json
[
  {"fact_ids": ["d0fb9ec26403982b"], "reason": "The active proof again needs this boundary estimate."}
]
```

## T32 fact_revoke

[工具文案](tools/graph.md#t32-fact_revoke) · 1 组

只有反例直接否定原陈述且已经核对其作用域时才考虑级联撤销。

```json
[
  {"fact_id": "d0fb9ec26403982b", "reason": "The statement asserts $x^2>x$ for every $x>0$, contradicted by $x=1$."}
]
```

## T33 math_proof_refinement

[工具文案](tools/refinement.md#t33-math_proof_refinement) · 11 组

外部管理者处理计划、读取、定向停止和疑误处理。分支内部动作见同号 Refiner 声明。

```json
[
  {
    "action": "plan_save", "projectId": "project-example-001", "baseArtifactId": "pa-0123456789ab",
    "contentHash": null, "planId": null, "branchId": null, "taskId": null, "name": "Direct bound",
    "objective": "Derive the same lower bound without invoking compactness.", "type": "bypass",
    "constraints": {"forbidFactIds": ["7c5a91de8420b613"], "startFactIds": null, "targetFactIds": null, "preserveFactIds": null, "allowFactIds": null, "preferredMethods": null, "excludedMethods": null},
    "taskBudget": {"maxWorkers": 2, "maxRounds": null, "maxFacts": null, "timeoutSeconds": null}, "status": null,
    "reason": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null,
    "workerId": null, "workerTask": null, "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "plan_get", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": "rp-7777777777777777777777777777777777777777777777777777777777777777", "branchId": null,
    "taskId": null, "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null,
    "status": null, "reason": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "workerId": null, "workerTask": null, "runId": null, "force": null, "outcome": null,
    "confirmRevoke": null
  },
  {
    "action": "plan_start", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": "rp-7777777777777777777777777777777777777777777777777777777777777777", "branchId": null,
    "taskId": null, "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null,
    "status": null, "reason": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "workerId": null, "workerTask": null, "runId": null, "force": null, "outcome": null,
    "confirmRevoke": null
  },
  {
    "action": "branch_list", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": null, "taskId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "searchKind": null, "workerId": null, "workerTask": null,
    "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "branch_get", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "searchKind": null, "workerId": null, "workerTask": null,
    "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "task_list", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "searchKind": null, "workerId": null, "workerTask": null,
    "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "task_get", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "searchKind": null, "workerId": null, "workerTask": null,
    "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "context_layer", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab", "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": "L1",
    "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "workerId": null,
    "workerTask": null, "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "context_layer", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": "L4",
    "query": "outward conormal", "fields": null, "cursor": null, "limit": null, "searchKind": "facts",
    "workerId": null, "workerTask": null, "runId": null, "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "stop_worker", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null, "reason": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "searchKind": null, "workerId": null, "workerTask": null,
    "runId": "run-example-001", "force": null, "outcome": null, "confirmRevoke": null
  },
  {
    "action": "resolve_error", "projectId": "project-example-001", "baseArtifactId": null, "contentHash": null,
    "planId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null, "objective": null, "type": null,
    "constraints": null, "taskBudget": null, "status": null,
    "reason": "Independent review located the compensating sign in the normal convention.", "layer": null,
    "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "workerId": null,
    "workerTask": null, "runId": null, "force": null, "outcome": "no_error", "confirmRevoke": null
  }
]
```

## T33 math_refiner

[工具文案](tools/refinement.md#t33-math_proof_refinement) · 14 组

绑定的旧分支 Refiner。`projectId` 留空使用绑定项目。

```json
[
  {
    "action": "branch_list", "projectId": null, "branchId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": null
  },
  {
    "action": "branch_get", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": null
  },
  {
    "action": "import_facts", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null,
    "factIds": ["d0fb9ec26403982b"], "toStatus": null, "status": null,
    "reason": "The bound uses the signed conormal identity.", "handoff": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null,
    "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null,
    "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null
  },
  {
    "action": "task_create", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": "Derive the same lower bound without invoking compactness.", "type": "bypass", "constraints": null,
    "taskBudget": null, "factIds": null, "toStatus": null, "status": null, "reason": null, "handoff": null,
    "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null,
    "claim": null, "detail": null, "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null,
    "model": null, "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": null
  },
  {
    "action": "task_list", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": null
  },
  {
    "action": "task_get", "projectId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": null
  },
  {
    "action": "task_transition", "projectId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": "paused",
    "status": null, "reason": "An assumption needs review.", "handoff": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null,
    "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null,
    "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null
  },
  {
    "action": "context_layer", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null,
    "toStatus": null, "status": null, "reason": null, "handoff": null, "layer": "L1", "query": null, "fields": null,
    "cursor": null, "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": null
  },
  {
    "action": "context_layer", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": "L4", "query": "outward conormal", "fields": null,
    "cursor": null, "limit": null, "searchKind": "facts", "kind": null, "claim": null, "detail": null,
    "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null,
    "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null
  },
  {
    "action": "branch_memory_add", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": "obstacle",
    "claim": "The sign of the boundary term still needs a proof.", "detail": null, "workerId": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": null
  },
  {
    "action": "run_worker", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null,
    "toStatus": null, "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null,
    "cursor": null, "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null,
    "workerId": "worker-1",
    "workerTask": "Replace the sequential argument with a pointwise bound. Keep every boundary assumption.",
    "runId": null, "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": "branch-run-1"
  },
  {
    "action": "stop_worker", "projectId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerId": null,
    "workerTask": null, "runId": "run-example-001", "timeoutSeconds": null, "model": null, "thinkingLevel": null,
    "force": null, "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": null
  },
  {
    "action": "prepare_review", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null,
    "factIds": ["d0fb9ec26403982b"], "toStatus": null, "status": null, "reason": null, "handoff": null,
    "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null,
    "claim": null, "detail": null, "workerId": null, "workerTask": null, "runId": null, "timeoutSeconds": null,
    "model": null, "thinkingLevel": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": "The proof now uses only the stated boundary hypotheses.",
    "idempotencyKey": null
  },
  {
    "action": "report_error", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": ["d0fb9ec26403982b"],
    "toStatus": null, "status": null,
    "reason": "The integration by parts changes the boundary orientation without changing the sign.",
    "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null,
    "kind": null, "claim": null, "detail": null, "workerId": null, "workerTask": null, "runId": null,
    "timeoutSeconds": null, "model": null, "thinkingLevel": null, "force": null, "targetStatement": null,
    "concludingFactId": null, "replacementMap": null, "commentary": null, "idempotencyKey": null
  }
]
```

## T33 math_team_refinement

[工具文案](tools/refinement.md#t33-math_proof_refinement) · 14 组

绑定的新分支 Refiner。`projectId` 留空使用绑定项目。定向停止核对原运行和研究员。

```json
[
  {
    "action": "branch_list", "projectId": null, "branchId": null, "taskId": null, "name": null, "objective": null,
    "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null, "status": null,
    "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null,
    "searchKind": null, "kind": null, "claim": null, "detail": null, "workerTask": null, "runId": null,
    "timeoutSeconds": null, "force": null, "targetStatement": null, "concludingFactId": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "branch_get", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "import_facts", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null,
    "factIds": ["d0fb9ec26403982b"], "toStatus": null, "status": null,
    "reason": "The bound uses the signed conormal identity.", "handoff": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "concludingFactId": null, "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "task_create", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": "Derive the same lower bound without invoking compactness.", "type": "bypass", "constraints": null,
    "taskBudget": null, "factIds": null, "toStatus": null, "status": null, "reason": null, "handoff": null,
    "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null,
    "claim": null, "detail": null, "workerTask": null, "runId": null, "timeoutSeconds": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": null, "researcher": null
  },
  {
    "action": "task_list", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "task_get", "projectId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerTask": null,
    "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "task_transition", "projectId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": "paused",
    "status": null, "reason": "An assumption needs review.", "handoff": null, "layer": null, "query": null,
    "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "concludingFactId": null, "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "context_layer", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null,
    "toStatus": null, "status": null, "reason": null, "handoff": null, "layer": "L1", "query": null, "fields": null,
    "cursor": null, "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "concludingFactId": null, "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "context_layer", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": "L4", "query": "outward conormal", "fields": null,
    "cursor": null, "limit": null, "searchKind": "facts", "kind": null, "claim": null, "detail": null,
    "workerTask": null, "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null,
    "concludingFactId": null, "replacementMap": null, "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "branch_memory_add", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": "obstacle",
    "claim": "The sign of the boundary term still needs a proof.", "detail": null, "workerTask": null, "runId": null,
    "timeoutSeconds": null, "force": null, "targetStatement": null, "concludingFactId": null, "replacementMap": null,
    "commentary": null, "idempotencyKey": null, "researcher": null
  },
  {
    "action": "run_worker", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null,
    "toStatus": null, "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null,
    "cursor": null, "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null,
    "workerTask": "Replace the sequential argument with a pointwise bound. Keep every boundary assumption.",
    "runId": null, "timeoutSeconds": null, "force": null, "targetStatement": null, "concludingFactId": null,
    "replacementMap": null, "commentary": null, "idempotencyKey": "branch-run-1", "researcher": "Iris"
  },
  {
    "action": "stop_worker", "projectId": null, "branchId": null, "taskId": "rt-0123456789ab", "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": null, "toStatus": null,
    "status": null, "reason": null, "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null,
    "limit": null, "searchKind": null, "kind": null, "claim": null, "detail": null, "workerTask": null,
    "runId": "run-example-001", "timeoutSeconds": null, "force": null, "targetStatement": null,
    "concludingFactId": null, "replacementMap": null, "commentary": null, "idempotencyKey": null,
    "researcher": "Iris"
  },
  {
    "action": "prepare_review", "projectId": null, "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null,
    "factIds": ["d0fb9ec26403982b"], "toStatus": null, "status": null, "reason": null, "handoff": null,
    "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null, "kind": null,
    "claim": null, "detail": null, "workerTask": null, "runId": null, "timeoutSeconds": null, "force": null,
    "targetStatement": null, "concludingFactId": null, "replacementMap": null,
    "commentary": "The proof now uses only the stated boundary hypotheses.", "idempotencyKey": null,
    "researcher": null
  },
  {
    "action": "report_error", "projectId": null, "branchId": "rb-0123456789ab", "taskId": null, "name": null,
    "objective": null, "type": null, "constraints": null, "taskBudget": null, "factIds": ["d0fb9ec26403982b"],
    "toStatus": null, "status": null,
    "reason": "The integration by parts changes the boundary orientation without changing the sign.",
    "handoff": null, "layer": null, "query": null, "fields": null, "cursor": null, "limit": null, "searchKind": null,
    "kind": null, "claim": null, "detail": null, "workerTask": null, "runId": null, "timeoutSeconds": null,
    "force": null, "targetStatement": null, "concludingFactId": null, "replacementMap": null, "commentary": null,
    "idempotencyKey": null, "researcher": null
  }
]
```

## T34 math_paper

[工具文案](tools/manuscript.md#t34-math_paper) · 13 组

`authorize_proposal` 和 `reject_proposal` 是两项独立决定。授权示例以对指定提案和基线已明确同意为前提。

```json
[
  {
    "action": "list_sources", "projectId": null, "includeSubprojects": null, "paperId": null, "title": null,
    "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "inspect_source", "projectId": "project-example-001", "includeSubprojects": null, "paperId": null,
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "role_status", "projectId": null, "includeSubprojects": null, "paperId": null, "title": null,
    "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "create", "projectId": null, "includeSubprojects": null, "paperId": null, "title": null, "brief": null,
    "autoDraft": false, "idempotencyKey": "paper-1",
    "sources": [{"projectId": "project-example-001", "artifactId": "pa-0123456789ab", "headlineFactIds": ["d0fb9ec26403982b"], "artifactContentHash": null, "label": null}],
    "proposalId": null, "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null,
    "theme": null, "revisionScope": null, "instructions": null, "version": null, "includeArchived": null,
    "archived": null, "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null,
    "confirmMicroEdit": null
  },
  {
    "action": "resume", "projectId": null, "includeSubprojects": null, "paperId": "paper-example-001", "title": null,
    "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "polish", "projectId": null, "includeSubprojects": null, "paperId": "paper-example-001", "title": null,
    "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": "prose",
    "revisionScope": "prose_only", "instructions": "Clarify the transition into the boundary estimate.",
    "version": null, "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null,
    "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "list", "projectId": null, "includeSubprojects": null, "paperId": null, "title": null, "brief": null,
    "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null, "authorized": null,
    "baseArtifactId": null, "branchName": null, "reason": null, "theme": null, "revisionScope": null,
    "instructions": null, "version": null, "includeArchived": null, "archived": null, "query": null, "fields": null,
    "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "status", "projectId": null, "includeSubprojects": null, "paperId": "paper-example-001", "title": null,
    "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "deliver", "projectId": null, "includeSubprojects": null, "paperId": "paper-example-001",
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": "prose_only", "instructions": null, "version": "v2", "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "archive", "projectId": null, "includeSubprojects": null, "paperId": "paper-example-001",
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": true,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "list_proposals", "projectId": null, "includeSubprojects": null, "paperId": "paper-example-001",
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null, "proposalId": null,
    "authorized": null, "baseArtifactId": null, "branchName": null, "reason": null, "theme": null,
    "revisionScope": null, "instructions": null, "version": null, "includeArchived": null, "archived": null,
    "query": null, "fields": null, "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "authorize_proposal", "projectId": null, "includeSubprojects": null, "paperId": "paper-example-001",
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null,
    "proposalId": "prop-0123456789ab", "authorized": true, "baseArtifactId": "pa-0123456789ab", "branchName": null,
    "reason": null, "theme": null, "revisionScope": null, "instructions": null, "version": null,
    "includeArchived": null, "archived": null, "query": null, "fields": null, "limit": null, "cursor": null,
    "waiveIssues": null, "confirmMicroEdit": null
  },
  {
    "action": "reject_proposal", "projectId": null, "includeSubprojects": null, "paperId": "paper-example-001",
    "title": null, "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null,
    "proposalId": "prop-0123456789ab", "authorized": null, "baseArtifactId": null, "branchName": null,
    "reason": "The present proof already isolates the dependence.", "theme": null, "revisionScope": null,
    "instructions": null, "version": null, "includeArchived": null, "archived": null, "query": null, "fields": null,
    "limit": null, "cursor": null, "waiveIssues": null, "confirmMicroEdit": null
  }
]
```

## T35 paper_source_graph

[工具文案](tools/manuscript.md#t35-paper_source_graph) · 6 组

`skeleton` 指论文来源闭包，其余以已挂载项目为界。

```json
[
  {
    "action": "skeleton", "cursor": null, "projectId": null, "factId": null, "factIds": null, "query": null,
    "anchorId": null, "depth": null, "limit": null, "includeSolvedSubgoals": null, "includeFolded": null,
    "includeVerified": null, "expandEncapsulated": null
  },
  {
    "action": "map", "cursor": null, "projectId": "project-example-001", "factId": null, "factIds": null,
    "query": null, "anchorId": null, "depth": null, "limit": null, "includeSolvedSubgoals": null,
    "includeFolded": null, "includeVerified": null, "expandEncapsulated": null
  },
  {
    "action": "get", "cursor": null, "projectId": "project-example-001", "factId": "d0fb9ec26403982b",
    "factIds": null, "query": null, "anchorId": null, "depth": null, "limit": null, "includeSolvedSubgoals": null,
    "includeFolded": null, "includeVerified": null, "expandEncapsulated": null
  },
  {
    "action": "batch_get", "cursor": null, "projectId": "project-example-001", "factId": null,
    "factIds": ["d0fb9ec26403982b", "7c5a91de8420b613"], "query": null, "anchorId": null, "depth": null,
    "limit": null, "includeSolvedSubgoals": null, "includeFolded": null, "includeVerified": null,
    "expandEncapsulated": null
  },
  {
    "action": "search", "cursor": null, "projectId": "project-example-001", "factId": null, "factIds": null,
    "query": "boundary term", "anchorId": null, "depth": null, "limit": null, "includeSolvedSubgoals": null,
    "includeFolded": null, "includeVerified": null, "expandEncapsulated": null
  },
  {
    "action": "neighbors", "cursor": null, "projectId": "project-example-001", "factId": null, "factIds": null,
    "query": null, "anchorId": "d0fb9ec26403982b", "depth": 1, "limit": null, "includeSolvedSubgoals": null,
    "includeFolded": null, "includeVerified": null, "expandEncapsulated": null
  }
]
```

## T36 paper_source_memory

[工具文案](tools/manuscript.md#t36-paper_source_memory) · 6 组

```json
[
  {
    "action": "gm_recent", "cursor": null, "projectId": "project-example-001", "query": null, "id": null,
    "kinds": null, "author": null, "subgoal": null, "subgoalId": null, "status": null, "beforeId": null,
    "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  },
  {
    "action": "gm_search", "cursor": null, "projectId": "project-example-001", "query": "boundary term", "id": null,
    "kinds": null, "author": null, "subgoal": null, "subgoalId": null, "status": null, "beforeId": null,
    "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  },
  {
    "action": "gm_get", "cursor": null, "projectId": "project-example-001", "query": null, "id": "2a761bc8de072930",
    "kinds": null, "author": null, "subgoal": null, "subgoalId": null, "status": null, "beforeId": null,
    "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  },
  {
    "action": "glossary", "cursor": null, "projectId": "project-example-001", "query": null, "id": null,
    "kinds": null, "author": null, "subgoal": null, "subgoalId": null, "status": null, "beforeId": null,
    "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  },
  {
    "action": "subgoals", "cursor": null, "projectId": "project-example-001", "query": null, "id": null,
    "kinds": null, "author": null, "subgoal": null, "subgoalId": "sg-conormal", "status": null, "beforeId": null,
    "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  },
  {
    "action": "project_docs", "cursor": null, "projectId": "project-example-001", "query": null, "id": null,
    "kinds": null, "author": null, "subgoal": null, "subgoalId": null, "status": null, "beforeId": null,
    "limit": null, "limitPerKind": null, "includeVerified": null, "includeFolded": null
  }
]
```

## T37 paper_file

[工具文案](tools/manuscript.md#t37-paper_file) · 4 组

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

[工具文案](tools/manuscript.md#t37-paper_file) · 4 组

Writer 仅在本次冻结范围内修改所派正文。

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

[工具文案](tools/manuscript.md#t37-paper_file) · 2 组

Referee 只读本轮材料，由专用工具交评审。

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

[工具文案](tools/manuscript.md#t37-paper_file) · 3 组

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

## T37 paper_citation_file

[工具文案](tools/manuscript.md#t37-paper_file) · 2 组

Citation 只读获准材料，引文另走登记工具。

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

## T38 paper_compile

[工具文案](tools/manuscript.md#t38-paper_compile) · 1 组

```json
[
  {"version": "v1"}
]
```

## T39 paper_review_submit

[工具文案](tools/review.md#t39-paper_review_submit) · 2 组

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

[工具文案](tools/review.md#t40-paper_ledger_update) · 3 组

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

[工具文案](tools/review.md#t41-paper_dispatch) · 10 组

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

[工具文案](tools/review.md#t42-paper_deliver) · 3 组

三条分别表示初稿或数学检查、引文修订与纯文字修订。

```json
[
  {"version": "v1", "revisionScope": "math", "waiveIssues": null, "confirmMicroEdit": null, "staleDiffSummary": null},
  {"version": "v2", "revisionScope": "citation_only", "waiveIssues": null, "confirmMicroEdit": null, "staleDiffSummary": null},
  {"version": "v2", "revisionScope": "prose_only", "waiveIssues": null, "confirmMicroEdit": null, "staleDiffSummary": null}
]
```

## T43 start_refinement

[工具文案](tools/proof.md#t43-start_refinement) · 1 组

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

[工具文案](tools/proof.md#t44-submit_refinement_review) · 1 组

```json
[
  {
    "projectId": "project-example-001", "branchId": "rb-0123456789ab", "taskId": "rt-0123456789ab",
    "candidateRootFactIds": ["d0fb9ec26403982b"], "concludingFactId": null,
    "replacementMap": [{"oldFactId": "7c5a91de8420b613", "newFactId": "d0fb9ec26403982b", "relation": "exact", "newAssumptions": null, "assumptionsConfirmed": null, "downstreamRebuiltFactIds": null, "note": null}],
    "detail": null
  }
]
```

## T45 create_paper_from_artifact

[工具文案](tools/proof.md#t45-create_paper_from_artifact) · 1 组

```json
[
  {
    "projectId": "project-example-001", "artifactId": "pa-0123456789ab", "title": null, "brief": null,
    "autoDraft": false, "idempotencyKey": "paper-pin-1", "detail": null
  }
]
```

## T46 fork_project_from_proof

[工具文案](tools/proof.md#t46-fork_project_from_proof) · 2 组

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

[工具文案](tools/proof.md#t47-manage_proof_artifact) · 5 组

单根已结题例与独立成果例互相独立。切换族指针需另获确认。

```json
[
  {
    "action": "list", "projectId": "project-example-001", "artifactId": null, "rootFactIds": null,
    "artifactKind": null, "targetStatement": null, "title": null, "concludingFactId": null, "artifactFamilyId": null,
    "setCanonical": null, "target": null, "confirm": null, "cursor": null, "detail": null
  },
  {
    "action": "get", "projectId": "project-example-001", "artifactId": "pa-0123456789ab", "rootFactIds": null,
    "artifactKind": null, "targetStatement": null, "title": null, "concludingFactId": null, "artifactFamilyId": null,
    "setCanonical": null, "target": null, "confirm": null, "cursor": null, "detail": "full"
  },
  {
    "action": "extract", "projectId": "project-example-001", "artifactId": null, "rootFactIds": ["d0fb9ec26403982b"],
    "artifactKind": "goal_proof", "targetStatement": null, "title": null, "concludingFactId": null,
    "artifactFamilyId": null, "setCanonical": false, "target": null, "confirm": null, "cursor": null, "detail": null
  },
  {
    "action": "extract", "projectId": "project-example-001", "artifactId": null, "rootFactIds": ["7c5a91de8420b613"],
    "artifactKind": "independent_result",
    "targetStatement": "For every integer $n\\geq 1$, $\\sum_{k=1}^n(2k-1)=n^2$.", "title": null,
    "concludingFactId": null, "artifactFamilyId": null, "setCanonical": false, "target": null, "confirm": null,
    "cursor": null, "detail": null
  },
  {
    "action": "restore", "projectId": "project-example-001", "artifactId": "pa-0123456789ab", "rootFactIds": null,
    "artifactKind": null, "targetStatement": null, "title": null, "concludingFactId": null, "artifactFamilyId": null,
    "setCanonical": null, "target": "family", "confirm": true, "cursor": null, "detail": null
  }
]
```

## T48 decide_refinement_review

[工具文案](tools/proof.md#t48-decide_refinement_review) · 5 组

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

[工具文案](tools/horizons.md#t49-math_horizons) · 3 组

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

[工具文案](tools/horizons.md#t50-math_horizons_write) · 5 组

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

[工具文案](tools/horizons.md#t51-math_horizons_curate) · 3 组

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

[工具文案](tools/horizons.md#t52-math_horizons_sources) · 7 组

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

## T53 math_horizons_dialogue

[工具文案](tools/horizons.md#t53-math_horizons_dialogue) · 2 组

第一条只讨论。第二条由原发起人从原会话取答复。

```json
[
  {
    "action": "ask", "cursor": null, "projectId": "project-example-001", "mode": "discussion",
    "body": "Which endpoint still needs a proof?", "requestId": null, "idempotencyKey": "question-1"
  },
  {
    "action": "check", "cursor": null, "projectId": null, "mode": null, "body": null,
    "requestId": "hd-1111111111111111111111111111111111111111111111111111111111111111", "idempotencyKey": null
  }
]
```

## T54 math_horizons_handoff

[工具文案](tools/horizons.md#t54-math_horizons_handoff) · 6 组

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

[工具文案](tools/settings.md#t55-math_context) · 9 组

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

[工具文案](tools/settings.md#t56-math_settings) · 10 组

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
    "action": "get_role", "agentId": null, "expectedRevision": null, "roleId": "explorer", "revision": null,
    "changes": null, "compilerPath": null, "fileId": null
  },
  {
    "action": "save_role", "agentId": null, "expectedRevision": null, "roleId": "explorer",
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

[工具文案](tools/settings.md#t57-math_dashboard_view) · 2 组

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

[工具文案](roster.md#受限材料读取) · 2 组

所用路径须在当前角色获准的材料内。每次续读均以当前回执中的 `nextCursor` 为准。

```json
[
  {"path": "PROBLEM.md"},
  {"path": "OPERATOR.md"}
]
```

## T58 math_staffing

[工具文案](roster.md#b-动作与参数) · 2 组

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

[工具文案](roster.md#t58-math_researcher) · 4 组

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
