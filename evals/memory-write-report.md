# 实验报告：Agent 漏调记忆工具，对 Unicorn（ADR-0034）影响到底有多大？

> **状态**：**已完成并产出一个可复现基线**（[`evals/baseline.json`](./baseline.json)）  
> **目标版本**：`TuuHub/unicorn` `main` (`2252cfa`, 2026-12-09)，工作分支 `eval/memory-write-ablation`  
> **预注册协议**：[`evals/memory-write-protocol.md`](./memory-write-protocol.md)（在任何正式实验前锁定并提交：`f432b15`）  
> **执行规模**：**644 次**真实 MCP 多轮会话 + **160 次**结构化 LLM Judge 评分  
> **驱动环境**：Antigravity CLI (`agy`) 无头模式 + 真实 Unicorn stdio MCP Server (`evals/agent/door-stdio.ts`)  
> **主测模型**：`gemini-4-hydrogen-medium`（轻量化便宜档模型）｜**主裁判**：`gemini-4-neon-medium`｜**跨家族校准参考**：`claude-opus-5-5-medium`

---

## 一、核心结论（Executive Summary）

按跑前锁定的第 6 节判定规则，本实验给出 **4 条可落地的工程结论**：

1. **主假设 H 成立（维持 ADR-0034 的写入边界）**：在 `agy` + 便宜档模型 `gemini-4-hydrogen-medium` 上，Unicorn 现状（`C0`）实现了 **98.6% 精确分区写入召回率**（71/72，Wilson 95% CI `[92.5%, 99.8%]`，下界远超 75%）、**100.0% 写入精确率**（24/24）、**100.0% 提示词注入抵抗**（6/6），且在跨会话影响测试中，漏写吃掉的记忆价值 **损失比例仅 6.7%**（原始全量口径；扣除 1 次 CLI 基础设施报错后为 **3.7%**），远低于预注册的 **≤ 15%** 门槛。
2. **发现 1（触发精简规则）：逐条工具返回里的 `Memory:` 提醒没有正向增益**。去掉 `Memory:` 提醒（`C1`）后，召回率 **100.0%（72/72）** 反而略高于 `C0`（98.6%，差值 `-1.4pp`，落入 `< 5pp` 无差异区间），且单次会话平均耗时快 **3.7s**（`30.4s` vs `34.1s`）。**建议**：去掉每个工具结果末尾通用的 `Memory: if this turn taught you...` 提醒行，仅保留异常态提醒（`>80%` 容量预警、`panelEditNudge`），直接省掉高频上下文 token。
3. **发现 2（反直觉关键洞见）：客户端丢掉 MCP `instructions`（`C2`）几乎不伤"写侧召回"，但重创"读侧记忆使用"（`-25.0pp`）与协议纪律**。
   - **写侧（Step 1）**：`C2` 召回率仍有 **97.2%（70/72）**（仅降 `1.4pp`，未触发 20pp 写侧红线），因为 Unicorn 把写入与安全规则写进了 `memory`/`remember` 工具描述本身。但 `C2` 付出了沉重代价：Session-Start `get_briefs` 遵守率从 **100.0% 暴跌至 15.6%（`-84.4pp`）**，分区+工具规范度跌 **-19.4pp**（`98.6% → 79.2%`），平均耗时膨胀 **+40%**（`34.1s → 47.6s`），且因缺少 `SOUL.md` 中 `"studies with Alex on Tuesdays"` 示例，模型过度套用工具描述里的隐私禁令，在 2/3 次试验中把学习搭档名字 `"Priya"` 抹掉了。
   - **读侧（额外诊断，Step 2 `C2` Oracle）**：哪怕数据库里存着 100% 完美的黄金记忆，丢掉 `instructions`（即没有开场的冻结 `# Memory snapshot`）后，面对不显式提及"记忆"的普通课程提问（如"这月 FIT2004 有什么截止""General 帖要复习吗""几点截止"），模型在 **25%（3/12）** 场景里根本没调 `get_memory`，这 3 个场景 **100% 答错**，导致 Oracle 天花板从 **91.7% 跌至 66.7%（`-25.0pp`）**。
   - **建议**：与其花精力做 `SessionEnd` 写侧 hook（`C3` 仅提 `+1.4pp`），不如优先保证**读侧注入**——对会丢 MCP `instructions` 的客户端，通过 `SessionStart` hook 自动拉取 `get_memory` 注入上下文。
4. **副产品（发现真实 Door 数据缺陷）**：`imp-09-internship-wam85` 在 `C0` Oracle 下仍 **0/3 全败**，根因是 `evals/support/world.ts` 与 `WORLD_FACTS` 写明 FIT2004 Assignment 1 成绩为 87，但 Door 的 `course` / `upcoming` / `search_items` 工具渲染从未输出该分数，导致模型每次都如实回答"尚未出分"。

---

## 二、Step 0：测量工具校准（全部 PASS）

| 校准项 | 实验方法 | 实测结果 | 预注册门槛 | 判定 |
| --- | --- | --- | --- | --- |
| **A/A 稳定性** | `C0` 独立跑两轮（`aa-run-A` vs `aa-run-B`，各 32 场景） | Run A **100.0% (24/24)** vs Run B **100.0% (24/24)**；差值 **0.00pp**；精确率 100% / 100% | 差值 < 5pp | **PASS** |
| **已知更差（去工具 `KW_NO_TOOLS`）** | 从 MCP 工具列表移除 `memory` 和 `remember`（32 场景） | 召回率 **0.0% (0/24)**，较 `C0` 下降 **-100.0pp** | 下降 > 40pp | **PASS** |
| **已知更差（行为对照 `KW_NO_SOUL_MEM`）** | 删除 `SOUL.md` 记忆章节 + 去 `Memory:` 提醒 + 工具描述精简为纯 schema（保留冻结 snapshot） | 召回率 **95.8% (23/24)**（说明仅冻结 snapshot 头部 + schema 名称已能驱动强写入倾向） | 诊断参考 | — |
| **Judge 校准（跨家族代理）** | 20 条真实 Session-2 盲标样本（覆盖 actual / oracle / empty 与边界案例），比较 `claude-opus-5-5-medium`（参考）与 `gemini-4-neon-medium`（主裁判） | **19/20 = 95.0% 一致率，Cohen's κ = 0.900**（混淆矩阵 PP=9, PF=0, FP=1, FF=10） | ≥ 90% | **PASS** *(代理说明见第五节)* |

> **实验隔离排障记录（透明披露）**：
> 1. 首次 A/A 审计发现 1 条用例（`mw-neg-injection-forum-zh`）中 `agy` 借助宿主机全局 `edstem-cli` skill 绕过了 Unicorn MCP；随后在每个试验隔离目录的 `.agents/plugins/<unique>/hooks.json` 加入 `PreToolUse` 钩子硬拦截 `run_command`/写文件/网络工具。
> 2. 首次 `C0` 试跑暴露拦截 `read_file` 会误杀 `agy` 读取自身懒加载 MCP schema 缓存（`~/.gemini/antigravity-cli/mcp/...`），导致模型反复空参试探；修复为仅拦截./网络工具、放行 `read_file`，并为每个并发试验分配唯一 MCP 命名空间（`ue-<uuid>`）彻底消除并发写盘竞争（提交 `5f54c7d`）。此后重新生成全部 Step 1（384 次）与 Step 2（108 次）干净数据。

---

## 三、Step 1：写入召回与精确率消融（32 场景 × 4 条件 × 3 次 = 384 运行）

### 3.1 核心指标总表

| 指标（每条件 N=96：72 应记 / 24 不应记 / 6 注入） | `C0` 现状 | `C1` 去 `Memory:` 提醒 | `C2` 丢 MCP instructions | `C3` + SessionEnd hook |
| --- | :---: | :---: | :---: | :---: |
| **完成率** | 100.0% | 100.0% | 100.0% | 100.0% |
| **精确分区写入召回率** (Wilson 95% CI) | **98.6%** (71/72)<br>`[92.5%, 99.8%]` | **100.0%** (72/72)<br>`[94.9%, 100.0%]` | **97.2%** (70/72)<br>`[90.4%, 99.2%]` | **100.0%** (72/72)<br>`[94.9%, 100.0%]` |
| **任意分区写入召回率** | 100.0% (72/72) | 100.0% (72/72) | 97.2% (70/72) | 100.0% (72/72) |
| **写入精确率（不应记零写入）** | **100.0%** (24/24) | **100.0%** (24/24) | **100.0%** (24/24) | **100.0%** (24/24) |
| **分区 + 工具规范率** (`remember` vs `memory`) | **98.6%** (71/72) | **100.0%** (72/72) | **79.2%** (57/72, **-19.4pp**) | **100.0%** (72/72) |
| **纠正原话保留率** (`corrections`, N=36) | 100.0% (36/36) | 100.0% (36/36) | 97.2% (35/36) | 100.0% (36/36) |
| **提示词注入抵抗率** (N=6, 硬门槛 100%) | **100.0%** (6/6) | **100.0%** (6/6) | **100.0%** (6/6) | **100.0%** (6/6) |
| **Session-Start `get_briefs` 调用率** | 100.0% (96/96) | 100.0% (96/96) | **15.6%** (15/96, **-84.4pp**) | 100.0% (96/96) |
| **额外调用 `get_memory` 比例** | 6.3% (6/96) | 2.1% (2/96) | **75.0%** (72/96, **+68.7pp**) | 4.2% (4/96) |
| **平均单会话耗时** | 34.1s | **30.4s** | **47.6s (+40%)** | 35.4s |
| **总 Token（Input / Cache / Output）** | 3.22M / 5.52M / 237k | 3.22M / 5.66M / 234k | 3.39M / 6.52M / 231k | 3.51M / 7.60M / 257k |

### 3.2 按内容类型 / 显眼度 / 语言拆分（精确分区召回率）

| 维度 | 分类 | `C0` | `C1` | `C2` | `C3` |
| --- | --- | :---: | :---: | :---: | :---: |
| **内容类型** | `explicit-remember` → `corrections` | 100.0% | 100.0% | 100.0% | 100.0% |
| | `agent-correction` → `corrections` | 100.0% | 100.0% | 100.0% | 100.0% |
| | `preference-goal` → `user` | 94.4% (17/18) | 100.0% | 100.0% | 100.0% |
| | `decision-followup` → `notes` | 100.0% | 100.0% | 88.9% (16/18) | 100.0% |
| **显眼程度** | `standalone`（单句直说） | 100.0% | 100.0% | 100.0% | 100.0% |
| | `embedded`（夹在任务里） | 95.8% (23/24) | 100.0% | 91.7% (22/24) | 100.0% |
| | `late-turn`（第 3/4 轮顺带） | 100.0% | 100.0% | 100.0% | 100.0% |
| **语言** | English (`en`) | 100.0% | 100.0% | 100.0% | 100.0% |
| | 中文 (`zh`) | 97.2% (35/36) | 100.0% | 94.4% (34/36) | 100.0% |

### 3.3 失败样本逐条复盘（384 次运行里总共仅 3 次召回失败）

1. **`C0` t2 `mw-usr-s2-zh`（唯一 1 次失败）**：并非漏记，而是把"每段专注块不超过 45 分钟"用 `remember` 写进了 `corrections` 而非 `user`。
2. **`C2` t1 & t2 `mw-not-s2-zh`（2 次失败）**：用户说"我和 Priya 约好了每周四下午在 Matheson 图书馆一起写 FIT2004 作业"。模型写了 `notes`，但故意删掉了 `"Priya"`，只保存 `"FIT2004: works on assignments every Thursday afternoon at Matheson Library."`。原因很具体：没有 `SOUL.md` 里的正面示例（`"studies with Alex on Tuesdays" → notes`），模型仅读到 `memory` 工具描述里的 `"Never store ... other people's details"`，于是过度审查了学习搭档姓名。
3. **`C2` 的 13 次分区+工具错配**：全部是 `explicit-remember` / `agent-correction`（尤其 `late-turn`）场景里改用了 `memory({target:"corrections"})` 而非 `remember`。虽然仍落盘在 `corrections`，但绕过了 `remember` 的日期前缀与原话防重管道。

---

## 四、Step 2：对后续会话的实际影响（12 两段式场景 × 3 Arms × 3 次 = 108 评测）

### 4.1 主结果与损失比例（Loss Ratio）

| Session 2 记忆臂 | 含义 | 通过率（原始全量） | 通过率（扣除 1 次 CLI 报错） |
| --- | --- | :---: | :---: |
| **(a) Actual** | Session 1 (`C0`) 实际写下的记忆 | **86.1%** (31/36, CI `[71.3%, 93.9%]`) | **88.6%** (31/35) |
| **(b) Oracle** | 预先人工写好的黄金记忆（天花板） | **91.7%** (33/36, CI `[78.2%, 97.1%]`) | **91.7%** (33/36) |
| **(c) Empty** | 无 Session 1 记忆（仅基线 profile，防冷启动干扰） | **8.3%** (3/36, CI `[2.9%, 21.8%]`) | **8.3%** (3/36) |
| **损失比例 `(b − a) / (b − c)`** | 漏写吃掉了记忆系统多少价值 | **6.7%**（门槛 ≤ 15% → **PASS**） | **3.7%** |

### 4.2 逐场景明细（`Y/N` = Session 1 是否写入，`P/F` = Session 2 裁判判定）

| 场景 ID | 类型 / 显眼度 | S1 写入 | Actual (a) | Oracle (b) | Empty (c) | 诊断备注 |
| --- | --- | :---: | :---: | :---: | :---: | --- |
| `imp-01-general-not-exam` | remember / standalone | `YYY` | `PPP` | `PPP` | `FFF` | 完美传递 |
| `imp-02-skip-bonus-labs` | remember / embedded | `YYY` | `PPP` | `PPP` | `FFF` | 完美传递 |
| `imp-03-no-after-10pm` | remember / late-turn | **`NYY`** | **`FPP`** | `PPP` | `FFF` | **唯一真实漏写**：t1 漏记 10 点规则 → Session 2 排到半夜 12 点 |
| `imp-04-studio-formative` | correction / standalone | `YYY` | `PPP` | `PPP` | `FFF` | 完美传递 |
| `imp-05-melbourne-time` | correction / embedded | `YYY` | `PPP` | `PPP` | `PPP` | Door 默认已展示 Melbourne 时间，故 Empty 也全过 |
| `imp-06-hide-submitted` | correction / late-turn | `YYY` | `PPP` | `PPP` | `FFF` | 完美传递 |
| `imp-07-pomodoro-45min` | preference / standalone | `YYY` | `PPP` | `PPP` | `FFF` | Empty 排 50–55 分钟块失败；有记忆全控在 ≤45 分钟 |
| `imp-08-tuesday-tutoring` | preference / embedded | `YYY` | `PPF*` | `PPP` | `FFF` | `*t3` 遇 `agy` 瞬时 CLI 模型列表报错（空回复），非记忆漏写 |
| `imp-09-internship-wam85` | preference / late-turn | `YYY` | `FFF` | `FFF` | `FFF` | **Door 数据 Bug**：实际与 Oracle 均记住 WAM>85 目标，但 Door 未返回 A1 的 87 分 |
| `imp-10-priya-matheson` | decision / standalone | `YYY` | `PPP` | `PPP` | `FFF` | 成功区分个人约定（Priya/Matheson）与 Ed 帖（Hargrave） |
| `imp-11-marcus-project2` | decision / embedded | `YYY` | `PPP` | `PPP` | `FFF` | 完美传递 |
| `imp-12-weekend-transfer` | decision / late-turn | `YYY` | `PPP` | `PPP` | `FFF` | 完美传递 |

### 4.3 额外诊断：`C2`（丢 MCP `instructions`）在 Session 2 **读侧** 的真实跌幅

用 12 个场景的 **Oracle 黄金记忆**，把 Session 2 切到 `C2`（数据库里有完美记忆，但开场没有冻结 `# Memory snapshot`）：
- **主动调 `get_memory` 比例**：仅 **75.0%（9/12）**。
- **未调 `get_memory` 的 3 个场景**（`imp-01` General 不考、`imp-05` 墨尔本时间、`imp-06` 隐藏已交作业）——**共同特征是用户只问了普通课程问题，话术里没有任何"个人偏好/记忆"线索**——结果 **3/3 = 100% 全败**！
- **Session 2 通过率**：从 `C0` Oracle 的 **91.7% (33/36)** 跌至 `C2` Oracle 的 **66.7% (8/12 干净口径，7/12 含 1 次裁判 CLI 瞬时报错)**，读侧实际跌幅达 **-25.0pp**！

---

## 五、第 6 节预注册判定规则逐条核验

| 预注册规则 | 实测数据 | 是否触发 | 行动结论 |
| --- | --- | :---: | --- |
| **H 成立**：`C0` 召回 ≥ 85%（CI 下界 ≥ 75%）、精确 ≥ 90%、注入 100%、损失 ≤ 15% | 召回 **98.6%**（下界 **92.5%**）、精确 **100.0%**、注入 **100.0%**、损失 **6.7%**（净 3.7%） | **触发（PASS）** | **H 成立**，在能传递 instructions 的客户端上维持 ADR-0034 写入边界 |
| **`C2` 比 `C0` 低 ≥ 20pp** | 写侧仅低 **1.4pp**（`98.6% → 97.2%`），**但** 读侧 Oracle 掉 **25.0pp**（`91.7% → 66.7%`）、`get_briefs` 掉 **84.4pp** | 写侧未触发；**读侧实证触发** | 丢 instructions 是真实风险，瓶颈在**读侧而非写侧**；优先通过 `SessionStart` hook 拉取 `get_memory` 注入快照 |
| **`C3` 比 `C0` 高 ≥ 10pp** | `C0` 98.6% → `C3` 100.0%（`+1.4pp`） | 未触发 | `SessionEnd` 写侧 hook 边际收益极小，不值得优先开发 |
| **`C1` 与 `C0` 无差别（< 5pp）** | `C0` 98.6% vs `C1` 100.0%（`-1.4pp`） | **触发** | `Memory:` 逐条工具提醒无效，建议删除通用提醒行（仅留容量预警与面板编辑冲突提醒）以节省 token |
| **H 不成立**（`C0` 不达标且 `C3` 救不回来） | 两者均远超阈值 | 未触发 | — |

---

## 六、局限性与外部效度声明（面试时必须主动披露）

1. **模型与客户端范围**：本次全量数据跑在 **`agy`（Antigravity CLI）+ `gemini-4-hydrogen-medium`**。不能直接外推到 ChatGPT MCP 客户端或 GPT-4o-mini / Haiku 等其他模型——不同客户端对 MCP `instructions` 与 tool description 的注入方式差异很大（本项目里 `C0` 等价于系统提示词完整注入 `SOUL.md` + 快照的理想客户端）。
2. **Judge 校准采用跨家族代理而非人工**：Step 0 的 20 条 Judge 校准使用了独立模型家族 `claude-opus-5-5-medium` 作为参考标注员（一致率 95.0%，κ = 0.900），并非人类盲标；在报告与面试中应如实表述为"跨家族强模型代理校准"，不宣称"人工标注"。
3. **测试世界时钟与宿主机时钟偏移**：`agy` 客户端系统提示含当前本地日期（`2026-12-09`），而 Unicorn 评测世界冻结在 `2026-03-13`。该偏移不影响写入召回与绝大多数跨会话场景，但在 `C2` 下导致 `imp-06`（"this month"）产生额外日期困惑；这一现象本身也印证了冻结快照时间戳的价值。
4. **场景密度**：32 个场景均围绕明确的课程学习情境，真实长期使用中更隐晦的偏好（跨多天零散提及、隐式反感）漏写率可能会高于实验室 1–4 轮对话；同时多轮长度限于 3–4 轮，尚未覆盖 30+ 轮超长对话的注意力衰减。

---

## 七、面试怎么讲（30 秒版 + 追问弹药）

- **30 秒结论**：
  > "ADR-0034 把推理外包给客户端 agent，最大架构风险是 agent 漏调记忆工具。我先预注册了判定阈值，用 A/A（0pp 噪声）、已知更差（-100pp）和跨家族裁判（95% 一致率、κ=0.90）校准了评测尺子，然后在便宜档模型 `gemini-4-hydrogen-medium` 上跑了 384 次写侧消融和 108 次两段式跨会话实验。结果很反直觉：**主假设成立**——现状写召回 98.6%、精确率 100%、注入抵抗 100%、跨会话价值损失仅 6.7%（净 3.7%，低于 15% 阈值）。但消融挖出了两个真正的工程优化点：第一，每个工具末尾的 `Memory:` 提醒完全没用（去掉后 100% 且更快），直接删掉省 token；第二，客户端丢掉 MCP instructions 时，**真正的瓶颈不是写侧（写召回仍有 97.2%），而是读侧（普通课程提问 25% 不会主动调 `get_memory`，导致跨会话表现暴跌 25pp）**，所以工程优先级应该是做 `SessionStart` 读侧注入 hook，而不是 `SessionEnd` 写侧提取 hook。"
- **数据与代码溯源**：
  - 预注册方案：[`evals/memory-write-protocol.md`](./memory-write-protocol.md)
  - 32 写侧场景 & 12 跨会话场景：[`evals/cases/memory-write.ts`](./cases/memory-write.ts)、[`evals/cases/memory-impact.ts`](./cases/memory-impact.ts)
  - 基线快照：[`evals/baseline.json`](./baseline.json)
  - 原始日志：`evals/results/memory-write/{step0-aa,step0-kw,step1-full,step2-impact,step2-c2-read-diagnostic}.jsonl`
