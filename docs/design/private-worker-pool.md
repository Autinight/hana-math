# 研究协作方案：Main 如何委托 Worker

以下用一个项目从建组讲到交卷。调用示例说明协作规则，实际入口见[研究运行时](../architecture/research.md)和[工具目录](../prompts/catalog.md)。也可直接查[决策编号](#按原编号查找)、[研究工具](research-tools.md)、[工程约束](context-delivery.md)和[回归场景](worker-validation.md#回归场景)。

**由 App 管理逻辑私有池。** Austin 决定项目可以使用哪些研究员、同时可以占用多少资源。Main 阅读数学进展，决定下一步由谁做什么。引擎负责核对权限、交付任务、安排独立核验、记录结果和结算点数。

## 研究协作的三条原则

1. **严格守住权限、归属和核验边界。** 候选证明可以讨论、修改和送审，只有通过独立核验才能登记为 Fact。不能冒用同伴的身份交卷，不能超出项目授权或实际并发额度。
2. **工程限制由引擎处理。** 32 KiB 限制一次回复的大小。研究员写入一份长笔记后，有权读取的人应当能逐页读完，无须作者预先拆稿。命题末尾的假设不能因显示长度而消失。
3. **数学判断交给研究员。** 在题设和委托范围内，研究员自行选择路线、检索顺序和追溯深度，并核对实际依赖。引擎不凭字数、措辞或调用次数判断论证是否充分。Main 仍须按时审查研究进展。

验收一项限制时要检验两件事：研究员在授权范围内能否完成任务，越界的动作能否被拦住。具体办法见[如何审查一项限制](research-tools.md#如何审查一项限制)。

下面用一个并发额度为 4 点的项目说明整个过程。研究目标是单位球中自由边界极小曲面的面积下界及等号情形。Main 想请 Talent 另证一条引理时，项目只剩 2 点。等到余额恢复到 3 点，那条引理已经有了证明。Main 因而把 Talent 派去攻克另一处困难。

[建组与授权](#建组与授权) → [第一次派工](#第一次派工) → [研究中途](#研究中途) → [核验与交卷](#核验与交卷) → [重新派工与停止](#重新派工与停止) → [定期审查](#定期审查)

示例中的名字、编号和任务均为演示数据。`Engine` 指 Hana Math 引擎，`Main → spawn Talent` 表示 Main 请求引擎启动 Talent。示例保留英文内部消息，动作名不代表已发布的接口。

## 建组与授权

### 私有研究员池

Hana Math 的私有池初始为空，与全局编程子代理池分开。Austin 可以从内置 Worker 模板创建研究员，也可以复制已有配置再修改。每个人有独立的头像、英文简介、工作规范、模型、思考强度和 `Cost`。复制配置不会复制私人笔记、会话和在途任务。

Austin 给每位研究员设置两个名字。**显示名只给 Austin 看**，可以中英文混写，也可以重复。**罗马名是调用名**，在整个私有池内唯一。Director、Main 和研究员之间只使用罗马名。以下是 Austin 视角的示例，池中没有预置成员。

| 显示名（仅 Austin 可见） | 罗马名（调用时使用） | 分工 | Cost |
|---|---|---|---:|
| 天才少女 | Talent | 寻找新证明，攻克主要障碍 | 3 |
| 鸢尾 Iris | Iris | 建立辅助引理 | 1 |
| 山梨 | Rowan | 探索证明路线 | 1 |
| Sage | Sage | 独立检查特殊情形 | 1 |

新建、复制或修改罗马名时，保存前检查私有池。比如 `Iris` 已经有人使用：

```text
Austin → 复制研究员，给新成员填写罗马名 Iris
私有池 → Austin：罗马名 Iris 已被占用，请换一个。
Austin → 改填尚未使用的罗马名，保存成功
```

重名时原成员不受影响，系统不自动追加序号。单独修改显示名不会改变调用名，也不通知研究团队。

`Cost` 是研究员工作时占用的点数，`Capacity` 是父项目与子项目共用的点数上限，两者均为正整数。结清后点数才可再用。4 点可以同时供 Iris、Rowan、Sage 工作，也可以供 Talent 和其中一人工作。Main 不必用满额度。精炼须同时满足[点数和原有并发限制](context-delivery.md#并发点数)。

### 角色如何介绍自己

`identity.md` 介绍本人职责，`AGENTS.md` 写稳定的学术要求与判断标准。以 Main 为例，判断已验结果能否覆盖原题属于工作规范；开工读哪些文件由启动消息交代，定期审查的范围与时点由 Beat 提供。团队名单由项目提供，换人时不用改角色模板。

本人身份、工作规范、当次消息与名单简介的[英文样稿](role-writing-contract.md#四英文样例)及统一 TeX 书写要求，以[角色提示词写作契约](role-writing-contract.md)为准。

### 项目名单

旧版按项目槽位区分研究员。新项目直接从私有池选人。Director 只接收获准使用的罗马名，项目不再给成员另取名字。

```text
Austin → Director
  这个项目用 Talent、Iris、Rowan 和 Sage，Capacity 设为 4。

Director → 引擎：核对这四个人，保存本项目的授权和额度
Director → Austin：已授权 Talent、Iris、Rowan、Sage，并发上限 4 点。
```

项目各自授权。同一名研究员可以跨项目沿用罗马名；知道名字不代表能调度。只有 Austin 本人或经核实的 Director 可以扩大项目名单。Main 只能从获准人员中派工。子项目只继承父项目明确指定的授权子集，不能凭人数、缺省名单或旧授权拿到额外人选。

授权本身不启动研究员。名单必须在 Main 第一次收到项目消息前生效。启动时只发一次项目目标、名单、当前策略、首次审查和必要的查询入口。以下只展示其中的名单：

```text
Engine → Main
  Available researchers · Capacity: 4 points
  Talent [Cost: 3] — Tackles difficult proof gaps and develops new strategies.
  Iris, Rowan, Sage [Cost: 1 each] — Explore proof routes and prove supporting lemmas.
```

Main 只用罗马名派工、指导、改派和停止。即使 Austin 在界面上看到「鸢尾 Iris」，团队名单、本人收到的任务、状态查询、交卷、退出通知和错误提示里都只写 `Iris`。引擎不拿显示名或内部编号替代罗马名。

Main 能看到获准人员的用途、点数和必要的可用状态。模型、供应商、思考强度和内部角色 ID 留在后台，Main 不能在派工时覆盖。名单在换任、授权、罗马名或人员可用性实际变化时更新。只换模型且职责不变，无须重发介绍。

若项目另有只读 Explorer，Main 只需知道它可以比较路线和寻找反例，其建议仍需证明。独立 Verifier 由引擎安排，不列为 Main 可派遣的研究员。

## 第一次派工

### 从两次调用改为一次

Main 先让 Iris 证明边界长度与面积的关系。旧流程中，Main 写完题目还要单独启动 Worker；Worker 收到启动消息后还要取题。

```text
原流程
Main → math_assign：把任务交给 Iris
引擎 → 保存 TASK.md，尚未启动
Main → math_project_main(start)：启动 Iris
引擎 → Iris：发送启动说明，不含任务正文
Iris → math_worker_context：领取任务
引擎 → Iris：返回 Main 写下的题目
```

```text
新流程
Main → spawn Iris：给出完整任务
引擎 → 核对授权、空闲状态和额度，预占 1 点，保存 TASK.md
引擎 → Iris：在第一条消息中直接附上这份任务
Engine → Main
  Iris started. Available capacity: 3/4.
```

Main 只派一次，引擎仍保留任务文件和回执。余额写作“剩余 / 总额”。如果宿主只确认受理，回执写 `accepted`；确认启动后才能写 `started`。同一次工作只占一次点数。

### Worker 第一次看到了什么

启动首行有两处独立变化：按①去掉已经由会话绑定的本项目长编号，按⑨使用研究员的罗马名。子目标、轮次、时限和纯文字要求照旧。

```text
原来  Project <current project ID> | <slot> | subgoal: sg-0001 | round 1/unlimited (timeout 14400s). Mathematics is text-only.
现在  Iris | subgoal: sg-0001 | round 1/unlimited (timeout 14400s). Mathematics is text-only.
```

再看同一条消息里新增的任务正文。下例是 Main 交给 Iris 的完整示例任务：

```text
Let Σ be a smooth, compact, connected, properly embedded free boundary
minimal surface in the closed unit ball of ℝ³, with nonempty boundary.
Prove that Length(∂Σ) = 2 Area(Σ). Justify the sign of the outward
conormal and every use of the divergence theorem. Submit a complete
text-only proof for independent verification.
```

Worker 从第一次模型请求起就能看到具体目标。原题、操作者要求、参考项目编号、轮次、时限和核验规则仍保留。已经收到任务正文时，无须再调用工具领取同一份任务。改派、压缩恢复或需要核对时，仍可查 `math_worker_context`。

### Worker 如何选择检索工具

② 解决了何时拿到题目。⑱ 解决的是拿到题目以后，哪些资料值得查。原来的启动消息列出了一串检索工具，角色规范和证明 Skill 又各列一次。新设计保留读题与核对职责，把工具说明写成“遇到什么问题、拿什么去查、结果能说明什么”。

```text
Iris → 阅读 PROBLEM.md 和 OPERATOR.md，弄清原题和限制
     → 用 math_worker_context 的 guidance 核对 Main 的当前指导
     → 本次绑定了 sg-0001，用 math_subgoal_read 核对这个子目标
```

下面仍是同一道长度恒等式。Iris 需要确定曲面边界的外单位余法向量是否等于位置向量。根据手头资料，她可以有不同的做法。

**Main 已给出相关引理的编号。** 直接查原文，不必先看整张图。

```text
Main → Iris
  For the boundary term, see Fact 7c5a91de8420b613.

Iris → fact_get 7c5a91de8420b613
     → 对照原命题与证明，确认单位球、自由边界及法向约定一致
     → 若确实用了这条引理，提交证明时将它列为前件
```

**只知道要找什么，不知道编号。** 用数学关键词定位候选，再判断是否适用。

```text
Iris → fact_search “outward conormal”：找到可能相关的引理
     → 用命中结果的完整编号调用 fact_get，核对原文
     → 发现引理多假设了旋转对称，当前题目不能直接引用
     → 改从自由边界正交条件和曲面位于球内推出外向符号
```

若 Iris 一开始就能从定义证明这一步，可以直接写出推导。若她想知道同伴是否遇到过符号问题，可以用 `gm_search` 搜索旧笔记，选中后用 `gm_get` 读原文。笔记可以提示思路，不能充当已验证的引理。

**允许省去无关检索，不能省去对实际依赖的核对。** 各工具的适用场景见[检索示例](research-tools.md#按需检索的工具说明)。

如果要检查同伴的推导、找回自己的笔记，或判断替代路线是否绕开某条引理，见[研究工具的具体例子](research-tools.md#怎样读笔记)和[如何查询事实图](research-tools.md#怎样查事实图)。下面回到 Iris 正在进行的委托。

## 研究中途

### 给正在研究的人补充思路

Main 还让 Rowan 研究等号情形。此时 Iris 和 Rowan 各占 1 点。

```text
Main → spawn Rowan：研究旋转对称情形下的等号条件
Engine → Main
  Rowan started. Available capacity: 2/4.

Main → steer Iris
  Try integrating the Laplacian of |X|²/2. Check the outward sign.
引擎 → 把建议送给正在做这道题的 Iris
```

这条建议不改题，不覆盖 `TASK.md`。Iris 仍占原来的 1 点。若 Worker 正在执行工具，让当前操作完成。若它已经交卷，报告未送达；不为转交旧建议重新启动它。

### 明确换题时怎样交卷

补充思路和换题都用 `steer`，只有 Main 明确改派并给出完整新题时才切换任务。例如，让 Rowan 从旋转对称情形改做过原点的情形：

```text
Main → steer Rowan：明确改派
  Replace the rotationally symmetric case with the following problem.
  For a smooth, compact, connected, properly embedded free boundary
  minimal surface Σ in the closed unit ball of ℝ³ with 0 ∈ Σ,
  prove Area(Σ) ≥ π. Do not assume rotational symmetry. Give a complete
  text-only proof and justify the use of monotonicity.

引擎 → 确认可切换，把新任务交给同一位 Rowan
Rowan → 按新题继续研究，仍占 1 点
```

旧流程中曾复现过“笔记记在新题下，交卷却记在旧题下”。改派后，笔记和交卷必须对应实际作答的题目。已经进入核验的候选仍按旧题完成核验；旧答卷不得结束新任务。如何在改派与交卷同时发生时核对版本，见[委托版本](context-delivery.md#委托版本)和[派工与停止回归](worker-validation.md#派工和停止)。

### 额度不足时

Iris 还没有交卷，Main 想请 Talent 用第一变分独立证明同一个长度恒等式。Talent 需要 3 点，项目只有 2 点可用。

```text
Main → spawn Talent

Engine → Main
  Insufficient capacity.
  Talent requires 3 points. Available: 2/4.
```

这次派工到此结束。引擎不扣点、不写任务、不排队、不换人，也不替 Main 停下其他工作。以后即使恢复了额度，旧请求也不会自动执行。

### Main 暂时没有下一步

原先 Main 需要主动调用 `wait` 或 `continue_work`。如果只结束回复，引擎可能再发一条“继续工作”的消息。新流程允许 Main 直接结束本轮：

```text
Main → 结束回复
引擎 → 不追加消息，项目保持活跃
Iris、Rowan → 继续各自的研究
```

下一条真实进展、用户或 Director 的消息、模式变化或到期审查都能让 Main 再次工作。Main 休息不暂停 Goal，也不撤销派工。

## 核验与交卷

### 一条 Fact 通过核验

Iris 提交候选后结束当次发言，等待独立核验。若需修订，引擎把摘要、问题位置、具体问题和修订建议送回原委托的 Worker。即使没有错误分类，也不能只给建议。只有通过核验并正式登记、回读确认的命题才作为新 Fact 通知 Main。

```text
Iris → fact_submit：提交命题与完整证明
引擎 → Verifier：独立核验
Verifier → 引擎：核验通过
引擎 → 确认事实图已登记，读回命题原文

Engine → Main
  Verified Fact 4e1a0875b39fc210
  Let Σ be a smooth, compact, connected, properly embedded free boundary
  minimal surface in the closed unit ball of ℝ³, with nonempty boundary.
  Then Length(∂Σ) = 2 Area(Σ).
```

这就是正常 Fact 通知的全部正文。原先显示的 `4e1a0875` 不能直接查证明。现在保留完整的 16 位编号和命题原文，证明与前件按需查阅。普通进展通知不再附项目抬头、人员介绍、全局状态、剪枝教程或派工要求。

```text
Main → 阅读命题，判断它解决了哪一步
     → 如需核对边界项，调用 fact_get 4e1a0875b39fc210
     → 如已足够，直接决定下一步，也可以结束回复
```

以前 Main 的工作规范要求每次唤醒都查事实图、近期公共记忆、项目状态和所有子目标。现在普通 Fact 不触发这套强制检查。此时 Iris 仍可能继续工作，项目余额仍为 2/4，Fact 通知不带余额。

### 消息何时到达

旧版把 Fact 提醒延迟 45 秒，交卷或退出提醒延迟 3 秒，相邻事件还有 20 秒冷却。旧版还把同一研究员的待发 Fact 合并，只保留最近 8 条。改动⑧一起移除这三项等待和旧的 Fact 合并规则。核对权限、项目状态和通知预算后，每条新 Fact 登记成功就交给 HanaAgent，不等 Main 空闲，也不等下一条 Fact。

```text
引擎 → HanaAgent：向绑定的 Main 会话提交报告
  Main 空闲       → 正常开始一轮
  Main 正在工作   → 当前生成和工具照常完成，最早在下一次模型请求中看到
  Main 正在收尾   → 由宿主接续处理，引擎不再补发同一份报告
```

例如，同一名研究员连续通过两条不同的 Fact，第二条不会覆盖第一条。重复上报同一条 Fact 时，引擎核对原投递记录，已经受理的报告不再重发。

```text
Fact A 登记成功 → 引擎立即向 HanaAgent 提交 A
Fact B 登记成功 → 引擎立即向 HanaAgent 提交 B
再次收到 A 的通过事件 → 核对 A 的回执，不重复提交
```

宿主受理不保证 Main 已经读到。Main 忙碌时，由 HanaAgent 安排消息何时进入对话；Hana Math 不另外建队列等它空闲。这里是宿主把消息送给 Main，和 Main 主动向 Worker 发 `steer` 是两个方向。

### 研究员结束本次工作

```text
Iris → handoff：交卷，引用已核验的 Fact
引擎 → 确认工作结束，结清本次运行，归还 1 点

Engine → Main
  Iris completed the boundary length identity (sg-0001).
  I integrated the Laplacian of |X|²/2 over Σ. The outward conormal is
  the position vector on the boundary, so the boundary integrand is 1.
  This proves the identity without assuming that Σ contains the origin.
  Verified result: 4e1a0875b39fc210.
  Available capacity: 3/4.
```

交卷报告说明谁结束了哪项工作，Fact 通知说明哪条命题已经成立。两者各有用途。交卷也可能报告遇阻或需要拆题，这不产生新的已验证结论。退出时同样等到结清才归还点数，余额随原报告发送，不再单独唤醒 Main。

## 重新派工与停止

### 额度恢复后重新判断

现在可以请 Talent 了。但刚才要他证明的长度恒等式已经成立。Main 读过结果，决定让他研究另一个仍然缺少证明的情形。

```text
Main → 不再派发那份长度恒等式任务
Main → spawn Talent：研究曲面不经过原点时的一般面积下界
Engine → Main
  Talent started. Available capacity: 0/4.
```

这是一份新委托。即使 Main 最后仍想要第二种证法，也必须重新派工。此时 Talent 占 3 点，仍在研究过原点情形的 Rowan 占 1 点。

### 完整转交研究员的摘要

以 Talent 接到的新题为例。假设他尝试了以原点为中心的单调性公式，写了三句交卷摘要。最后一句说明这条路线究竟卡在哪里。

```text
原流程
Talent → handoff (blocked)：提交摘要
引擎 → 摘要进入待发队列时只保留前 240 个字符
引擎 → 生成交卷事件通知时合并空白，再截到 140 个字符

新流程
Talent → handoff (blocked)：提交同一份摘要
引擎 → 确认运行结清，归还 3 点，原样转交摘要
Engine → Main
  Talent finished (blocked).

  I applied the monotonicity formula to balls centered at the origin.
  Since the surface is compact and misses the origin, all sufficiently
  small concentric balls are disjoint from it.

  The density at the center is therefore zero, so this argument gives
  only Area(Σ) ≥ 0, not the required Area(Σ) ≥ π.

  Available capacity: 3/4.
```

Main 可以据此判断问题出在选取的中心，无须让下一位研究员重走同一条路。完成、遇阻、需要拆题三种交卷都完整转交已接收的摘要，保留段落和公式。摘要仍由研究员自己写；证明仍从事实图按需读取。单独的 Fact 通知不变。

### 限时研究收到交卷后该做什么

㉚ 单独适用于限时研究。假设最多安排三轮，第一轮 Iris 就交卷说明缺少一个边界条件。旧版确认收到交卷后仍启动第二、第三轮，Main 在总结时也看不到这份说明。

新流程中，引擎核对并保存交卷，等本轮安全结束后，直接请 Main 总结。Main 收到交卷状态、完整说明及所附的有效 Fact 编号。未交卷时仍按原计划研究；有候选正在核验时，不能提前交卷。普通持久项目仍由 Main 决定是否另行派工。

### 停止时必须指明对象

回到 Talent 刚开工、尚未交卷的时刻，Talent 和 Rowan 合计占满 4 点。旧版 Main 调用 `stop` 时漏填研究员，会请求停止项目里的所有 Worker。新设计要求明确说明范围。下面三种操作从同一时刻分别开始。

```text
只停一人
Main → stop Rowan
引擎 → 仅通知 Rowan 停止，Talent 继续研究
引擎 → 确认 Rowan 结清后，随退出报告返回 Available capacity: 1/4.

停下全部研究员
Main → stop all
引擎 → 请求本项目全部 Worker 停止，逐一结清；全部结束后可用 4/4

没有说停谁
Main → stop
Engine → Main
  Specify a researcher or explicitly request "stop all".
引擎 → 没有人被停止，占用不变
```

`stop all` 只表示明确要求停下本项目的全部 Worker。它不等于停止 Goal。Goal 整体停止或结项时，原有的全员停止和清理流程保留；暂停 Goal 也不因此变成全员停工。

### 停止请求迟到时

沿用刚才只停 Rowan 的例子。Main 想停的是“过原点时的面积下界”这份工作。假设停止请求生效前，Rowan 已经交卷、结清，又接下了检查等号条件的新任务。

```text
Main → stop Rowan：针对原来的面积下界任务
        原任务已结束，Rowan 开始研究等号条件
引擎 → 执行前核对，发现已经换题
Engine → Main
  The original assignment has ended.
  The current assignment was not stopped.
```

Main 仍然只用罗马名点人。引擎核对的是 Main 发出指令时所针对的那份工作。即使研究员没换、会话没换，只要已经明确改派，旧指令就不能停掉新题。新任务继续占用原有点数。若 Main 看过最新情况仍想停止它，须重新下达指令。

## 定期审查

普通进展由 Main 按需处理。定期审查（Beat）仍按原定时点进行，收到消息或全员空闲都不重置计时。以 12:00 启动的项目为例：

```text
12:00  引擎 → Main：项目启动与首次审查，合并发送一次
12:17  引擎 → Main：一条 Verified Fact；Main 按需处理
12:30  引擎 → Main：30 分钟控制审查到期
       Main → 检查研究员、子目标和公共记忆，按当前策略调整工作，确认本次审查
  …
16:00  引擎 → Main：控制审查和 4 小时战略审查同时到期
       Main → 除控制检查外，重新评估总目标、证明依赖和替代路线，确认两个时点
```

若 Fact 恰好与审查同时到达，可在同一轮中分别呈现。Fact 正文保持原样，审查要求完整保留。普通回复、消息送达、会话压缩和换任都不能代替审查确认。漏确认的义务留到下一次有效输入或定期检查，不为同一件事反复自动续跑。

如果目标尚未完成而所有人意外空闲，最后一封交卷报告已让 Main 有机会重新安排，原定的 30 分钟审查再检查原因。Main 仍然可以决定暂不派工。

## 后台应当看到什么

在[隔离验证](../checklist.md#隔离验证)中核对真实的 App 任务。Austin 应能在 App 中区分同一研究员前后两次委托，看出等待核验的工作尚未结束，并能定向停止原运行。显示名和头像只用于获准的用户界面，不进入模型的任务或报告。一次派工不得为展示另建任务。

HanaAgent 原生子代理的头像行、子线程预览和宿主管理的续轮与恢复均不在首版范围。保留未来的[执行接口边界](context-delivery.md#原生子代理边界)，不做模拟。

## 按原编号查找

编号表示讨论顺序，不表示优先级。㉘ 已撤回，范围以[现行边界](../roadmap.md#现行边界)为准。对照下表查[回归场景](worker-validation.md#回归场景)，实际验证结果见 [1.1.0 记录](../validation-1.1.0.md)。

| 改动 | 原流程 | 目标行为 |
|---|---|---|
| [① 启动首行](#worker-第一次看到了什么) | 重复本项目长编号 | 只去掉该前缀，保留参考项目编号 |
| [② 领取任务](#worker-第一次看到了什么) | Worker 启动后再查题 | 首条消息附完整任务 |
| [③ 查证编号](#一条-fact-通过核验) | 通知只给前 8 位 | Fact 和交卷均给完整 16 位编号 |
| [④ 改派归属](#明确换题时怎样交卷) | 笔记和交卷可能分属两题 | 按实际作答的委托版本核对 |
| [⑤ 派工](#从两次调用改为一次) | 先 assign 再 start | 空闲时 `spawn`，运行中用 [steer](#给正在研究的人补充思路) |
| [⑥ 日常通知](#一条-fact-通过核验) | 反复附剪枝说明 | 普通进展不重发固定教程 |
| [⑦ 本轮结束](#main-暂时没有下一步) | 主动声明等待或自动续跑 | 自然休息，由真实事件和 Beat 唤醒 |
| [⑧ 投递时机](#消息何时到达) | 人为等待、冷却，合并待发 Fact 时只留最近 8 条 | 逐条及时提交宿主，保留回执核对与去重，不漏掉不同 Fact |
| [⑨ 显示名与罗马名](#私有研究员池) | 以槽位区分研究员，Main 可覆盖选模 | 显示名仅 Austin 可见；罗马名全池查重，[项目名单与调用](#项目名单)只用罗马名 |
| [⑩ Fact 正文](#一条-fact-通过核验) | 提醒中缺少命题原文 | `Verified Fact`、编号及入库命题 |
| [⑪ 角色文本](#角色如何介绍自己) | 简介混写操作要求 | 英文身份、本人规范和项目名单分开 |
| [⑫ 检查范围](#一条-fact-通过核验) | 每次唤醒都要求全局检查 | 普通 Fact 按需处理，保留[完整 Beat](#定期审查) |
| [⑬ 余额](#研究员结束本次工作) | 新增点数机制 | [派工](#从两次调用改为一次)和结清时随消息告知余额 |
| [⑭ 超额派工](#额度不足时) | 新增点数机制 | 立即拒绝；[额度恢复后由 Main 重新判断](#额度恢复后重新判断) |
| [⑮ 停止范围](#停止时必须指明对象) | 漏填对象会全停 | 明确点名或明确全停，否则拒绝 |
| [⑯ 停止请求的时效](#停止请求迟到时) | Main 点名时未指明所见的任务版本 | 原任务已结束或已改派，旧停止请求不影响新任务 |
| [⑰ 交卷摘要](#完整转交研究员的摘要) | 入队时截到 240 个字符，生成提醒再截到 140 个字符 | 三种交卷都完整转交已接收的摘要，保留换行和公式 |
| [⑱ Worker 按需检索](#worker-如何选择检索工具) | 启动时反复列出固定检索清单 | 保留读题、指导和绑定子目标核对；说明各工具何时用、如何查、结果如何判断 |
| [⑲ 重写全部工具](research-tools.md#重写全部工具) | 个别入口的参数、实际行为与说明不一致 | 逐项重写调用和返回方式、权限、出错后的处理及英文说明 |
| [⑳ 长证明首调](research-tools.md#长证明的第一页) | 首次超限后显式请求分段读取 | 首调直接返回第一页，明确未完及续读位置 |
| [㉑ 邻域查询](research-tools.md#查看一条-fact-附近的研究成果) | 只能查一至两跳，命题预览最多 300 字节 | 自选视角和半径，返回完整命题及关系，长结果分页，证明按需查 |
| [㉒ 全图查询](research-tools.md#查看整个项目的事实图) | 每条命题只显示前 180 字节 | 默认 `structure`；可直接用 `full` 另取全部命题原文；两种模式均可分页 |
| [㉓ 前件闭包](research-tools.md#追溯指定结论的全部前件) | 命题截到 180 字节，结果仍可能标为未截断 | 指定结论及其全部前件按依赖顺序返回，默认 `structure`，可直接 `full`，均可分页 |
| [㉔ Worker 查询闭包](research-tools.md#研究员自行追溯前件) | 只有 Main 能调用 `fact_closure` | 普通项目 Worker 可直接查本项目可见事实的前件闭包，限只读 |
| [㉕ Worker 比较路线](research-tools.md#比较两条路线用到了哪些引理) | 只有 Main 能调用 `fact_diff` | 普通项目 Worker 可只读比较两组已登记结果的共同与独有依赖 |
| [㉖ 完整读回研究笔记](research-tools.md#读回一份长研究笔记) | 公共笔记可写入，全文回复超限时却无法读取 | `gm_get` 短文直返，长文从第一页开始续读，保留权限隔离 |
| [㉗ 私人笔记的单篇续读](research-tools.md#续读自己的私人笔记) | `offset` 只能换笔记，单条过长时正文中段可能被省略 | `read` 用 `cursor` 续读正文；搜索命中长笔记时给出命中段落和从头读取的凭据 |
| [㉘ 路线差集分别分页](research-tools.md#比较两条路线用到了哪些引理) | 超大比较结果有截断提示 | **已撤回**：保留现行格式，不单设三套分页 |
| [㉙ 命题与剪枝理由](research-tools.md#命题里的小标题不能切掉假设) | 内部标题或字节截断可使限定条件消失 | 保留完整原文，归档只读，长文可续读 |
| [㉚ 限时交卷](#限时研究收到交卷后该做什么) | 收到交卷后仍开下一轮，总结缺交卷内容 | 停止该 Worker 后续轮次，向 Main 交付本次交卷再总结 |

[工具重写与优先修复](research-tools.md) · [派工实现](context-delivery.md) · [回归场景](worker-validation.md#回归场景) · [文档索引](../README.md)
