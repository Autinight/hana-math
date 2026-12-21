# T03 · 外部 Goal 调度

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T03](#t03-math_goal) | `math_goal` | 外部助手、Director | Start authorized Goal scheduling or inspect, pause, resume or stop an existing Goal. Pausing leaves current Worker runs in progress. |

## T03 math_goal

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_goal` | `start` | `projectId`、`authorized` | Start the first Goal of a ready project only with explicit permission to start and a confirmed roster and Capacity. Starting a Goal grants no researcher access. |
| `math_goal` | `resume` | `projectId` | Resume the existing Goal with its current Main unless a replacement was explicitly requested. |
| `math_goal` | `status` | `projectId` | Read scheduling, delivery, stop and recovery evidence. |
| `math_goal` | `pause` | `projectId` | Suspend automatic scheduling without stopping Worker runs. |
| `math_goal` | `stop` | `projectId` | Stop scheduled work and request a stop for all project Workers. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_goal` | `action` | 字符串 | 是 | Choose the scheduling operation. |
| `math_goal` | `projectId` | 字符串 | 是 | Full project ID, including the project- prefix. |
| `math_goal` | `authorized` | 布尔 | 否 | For start, use true only with explicit permission to start the project’s Goal. |
| `math_goal` | `newMain` | 布尔 | 否 | For an explicitly requested change of Main on the original project, set true on resume. Omit to retain the current Main. |
| `math_goal` | `restartAuthorization` | 对象 | 否 | Optional restart permission for this Goal at first start. |
| `math_goal` | `restartAuthorization.resume` | 字符串 | 是 | Use none to grant no restart permission or preserve-budget to permit eligible recovery. |
| `math_goal` | `force` | 布尔 | 否 | For stop, request immediate Worker termination. Cleanup is checked separately. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_goal` | `start` 成功 | Goal {{goalId}} is {{state}}. Initial delivery {{deliveryState}}. |
| `math_goal` | `start` · 已有 Goal | A Goal already exists. Check its status and resume that Goal if appropriate. |
| `math_goal` | `resume` 成功 | Goal {{goalId}} resumed at generation {{generation}}. Main delivery {{deliveryState}}. |
| `math_goal` | `resume` · 交接已提交 | The new Main is already committed. Once blockers clear, resume without requesting another replacement. |
| `math_goal` | `status` 成功 | Goal state {{state}}. Delivery and settlement details follow. |
| `math_goal` | `status` · 无调度 | This project has no managed Goal. |
| `math_goal` | `pause` 成功 | Scheduling paused. Work already in progress can continue. |
| `math_goal` | `pause` · 交接中 | A transition is in progress. Check status before issuing another control request. |
| `math_goal` | `stop` 成功 | Scheduling stop recorded. Worker settlement {{workerSettlement}}. |
| `math_goal` | `stop` · 清理不明 | Check workerStopReconciliation for the original runs. Do not infer settlement from the Goal state. |
| `math_goal` | 换任投递结果不明 | A replacement request is outstanding. Check mainHandoff and mainDelivery before resuming or requesting another change. |
| `math_goal` | 历史恢复未过 | The previous run history is not fully reconciled. Check recoveryReadiness and the original stop targets. |
| `math_goal` | 已停止但可见中断 | The review was interrupted. Follow the recovery option in the current delivery record. |
