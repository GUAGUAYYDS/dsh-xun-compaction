# dsh-xun-compaction · 汛的上下文潮汐

给本机 DSH 的**打牌专用自动压缩**。设计上平时走出厂策略；打牌回合达到阈值时，把旧段压成结构化底账并留住尾部原文；换回普通回合就走 DSH 原来的默认压缩。

> **候选 v0.2（2026-12-19 02:47，已落盘离线验证通过；还需重启 DSH 后开新窗验账）——只改一件事：`prePrune: false`。**
> 对 2026-12-19 通关线（session-3322b879…，562 次主模型调用、6 次压缩）的只读复盘发现：压力路径上先跑库存 tool-result-pruner 再进入摘要，改的是旧前缀，会让紧随其后的调用失去前缀缓存。四次 `pruned-only` 之后的下一主调用未命中输入分别是 172,560／144,453／141,687／141,564 tokens（前一次调用还只有 471／982／1,732／618）；第 2、5 轮摘要调用未命中 129,096／129,079（其余四轮摘要 479～560），且这两轮修剪替换的节点分别落在摘要输入的第 38／194、27／165 个。`prePrune: false` 在打牌回合的压力路径上跳过此次修剪、直接走原底账摘要；非打牌回合与 overflow 仍走继承的库存路径。**这是离线归因和估算，不是实测节省**：估算可少付约 74 万未命中 token（约 ¥0.73／闲时，占 ¥5.34 的约 13.6%），必须以新窗账本为准。要回退，把 `cordis.patch.yml` 的 `prePrune` 改回 `true`（生成器 `XUN_TIDE_PRE_PRUNE=true`）并让新窗读到；或恢复 `tmp/xun-tide-opt/baseline/dsh-xun-compaction/` 的 v0.1 包。详见 `tmp/xun-tide-opt/shadow/report.md`。
>
> **验收状态（2026-12-18 深夜，v0.1）：本轮冻结证据核到下面这些，结项不等于“所有场景全功能通过”。** 下面的“它做什么／怎么识别”是实现与预期说明，不都等于实机验收结果。
>
> **23:58 补记：后续活窗取证补上了“正式阈值实际触发”。** f13 生产窗在 200000 / 15000 下先出现 1 次 `pruned-only`，随后出现 1 次真实 `compaction`（203159 → 93910，saved 109249）。机械账已另份复核；冻结账本与下面 22:54 的首次挂载证据不改写。截至这一条，摘要语义和普通回合的实机退回尚未验收。
>
> **00:10 补记：** 16 份摘要全文做了语义抽检，结构全合格但有真实的语义校准瑕疵，不能报“语义全过”；f13 随后的普通非打牌 turn 实机观察到不再进入潮汐分支（无新 check/armed），但没把库存默认策略压到 727040 阈值真触发一次。详见下面两项与 `tmp/compaction-probe/semantic-review/semantic-audit.md`、`tmp/compaction-probe/ordinary-turn-audit.md`。
>
> **12-20 05:09 补记（只改提示词，未重开）：** 按语义审阅的最小改法给 `lib/core.mjs` 的 `LEDGER_INSTRUCTION` 补了提示：开头明示是“摘要器指令·不是用户消息”；禁止把摘要器自己的规矩记成“用户最新指令”或用户偏好；相关不等于因果，机制未定位只能写观察到什么；旧段状态写“截至被压旧段末态”；临时调试流水不抄进底账。`test/core.test.mjs` 补了对应断言。**未重新启用潮汐、未重跑摘要**：旧 16 份的瑕疵仍是旧证据，新提示词有没有效还没实测。

### 已核实

- **正式值在盘上，也进了一个新标准窗。** 本包 `cordis.patch.yml` 的 SHA-256 是 `821c31ad7eb6a4f4298f7afc9a4728a77acc04df01fa42c345f04f63c19549ce`，与切换前的生产备份相同；不设 `XUN_TIDE_*` 重跑生成器也得到 200000 / 15000 / 24000 / 2。独立新窗 `session-f13cfe7c-7c30-42f0-9fd8-2a91a06e9e7b` 的头为 `isSeeded:false, delegationDepth:0, agentPreset:"standard"`，用户说“来打牌吧”后，首条 `user-hint@8` 与首条 `armed` 都记 tokens 21239、threshold 200000、retainTarget 15000；22:54 的首次复查共 14 条检查，阈值未变，末次 tokens 52660、reason `tool/call:pwsh@122`。这是当时的首个读值快照，只证明读到了正式值；后续同一窗的真实触发见下一项。
- **正式值下的真实触发已补核（23:58 补记）。** 后续对同一 f13 窗做只读快照并复核：原始日志文件 `production-live-snapshot.zstd`（SHA-256 `2c541c70…f487bac`）是 1,194 个串联 zstd 帧；逐帧解压得 4,742,113 字节、1,945 条记录，全部 JSON 可解析（解压正文 SHA-256 `5ca04e52…2914473`）。按会话筛出的 241 行活账 `production-live-ledger.jsonl`（SHA-256 `47eec1f8…2ba8ec`）记 `check` 238、`armed` 1、`pruned-only` 1、`compaction` 1，带阈值的记录为 **200000 / 15000**。23:13:26 的 `pruned-only` 从 200481 降到 195819，记 `prunedChars` 18648；原始日志的 5 条 `compaction/prune` 对应 5 条紧随的 `tool/result` 替换，逐条消息/调用 ID 保留，正文实减 3436＋4121＋3848＋4166＋3077＝18648 字符，与账本相等。23:14:55 的 `compaction`（ID `06b6a8ec-306c-4464-90b7-c0c141848694`）在原始日志第 1280／1282／1284 行是完整 `start → summary → end`，账记 203159 → 93910、saved 109249、300 个节点、`shadowedTokenCount` 110170、摘要 3274 字符、`provider=deepseek-account/model=deepseek-flash/maxTokens=24000`，usage 与原始摘要逐项相同。下一事件 seq 1281 的检查点以 `replace` 8..1160 真正替换，折叠后移走的 300 个 seq 及顺序逐项等于 `shadowedSeqs`，检查点正文含真实落盘摘要全文；`comparisonIssues`、`rangeAudit.issues`、`pruneAudit.issues` 均为空。快照末活动面 202 节点（system 1／user 5／assistant 96／tool-result 100），活动面调用与结果全部配对。复算件为 `production-live-decoded.zstd`、`production-live-ledger.jsonl`、`production-live-audit-report.json`；该机械复核本身不含语义评分，语义抽检另见下文。
- **普通非打牌回合的行为性退回已实机观察（00:10 补记）。** 2026-12-19 00:06:48 在 f13 生产窗的 turn2 发一条普通对话（无游戏信号、无工具调用）；它 00:06:49 正常只回“普通回合退回验收收到。”。原始快照由 1,945 条增到 1,955 条，前 1,589,244 字节逐字节不变，新增恰为 turn2 入队、`turn/start`、一个 `step/start`、普通用户消息、time-context、投递确认、一条助手回话、`step/end`、`turn/end(completed)`；**新 turn 的 tool/call、tool/result、compaction 事件都为 0**。把归档事件喂给插件 `detectCardPlay()` 得 `{active:false,turn:2}`；f13 的 ledger 操作前后都是同样的 241 行，最后仍为 turn1 的 check，**turn2 零新增**。若被误判为打牌回合，源码会先写 `check`（甚至 `armed`）再看阈值，因此零新增不是“没到 200000 所以没写”。实机证实的是正式生产窗从打牌 turn 切回普通 turn 后未进潮汐分支、行为上退回默认；没直接插桩 `super` 调用，也没让库存默认策略真的压一次：该模型 `contextWindow=1048576`、`maxTokens=256000`，安装包默认阈值算得 727040，而该轮 usage 总 182299，远未到。只记“普通回合退回行为已观察；库存压缩在默认阈值实压未验”，不写成库存压缩也通过了。
- **冻结账本里的真实压缩都来自低阈值联调窗。** `final-snapshot.zstd`（SHA-256 `6ee67f67…dcf06a`）1356 条原始事件均能解析，`final-ledger.jsonl`（SHA-256 `495ab9a1…d6a78`）199 行，末时 22:43:12.775Z。账本跨三窗：`cd6d…` 26 行、`c0278a17…` 10 行只记了 200000 / 15000 下的 `check`／`armed`；全部 15 次 `compaction` 和 12 次 `pruned-only` 都出自 `session-0b0bee1b…`，该窗的 151 条带阈值记录是 **45000 / 6000**。它们是低阈值实跑，不是正式 200000 / 15000 的触发证据。
- **15 次压缩的账本、摘要与替换逐项对得上。** `comparisonIssues` 为空：每轮的真实 `compaction/start → compaction/summary → compaction/end`、摘要 ID、顺序、ledger 对应，以及 provider／model／maxTokens、usage、摘要字数与原文前缀、被替换节点数和 token 数、前后差额全部一致。逐轮 before 合计 687860，after 482723，saved 205137（单次 11220～16646）；首轮 45334 → 34114，省 11220，22 个节点，`shadowedTokenCount` 12288，摘要 3863 字符，`prunedChars` 0。
- **范围与修剪核到了活动面事件级。** 15 轮 `rangeAudit` 零问题：每轮摘要的 `shadowedRange` 与紧随其后的 `compact-checkpoint` 的 `surfaceOp` 起止相同，按活动面折叠后移除的 seq 和顺序恰为 `shadowedSeqs`，检查点 `sourceEventSeqs` 前两项是该轮 start、summary，余项逐项指向被替换事件，检查点正文含与真实摘要逐字相同的文本。真正替换历史的是检查点事件，不是摘要事件本身。`pruneAudit` 也零问题：30 条 `compaction/prune` 通知自身没有 `surfaceOp`，各自后一条 `tool/result` 才是替换；范围、来源、messageId、toolCallId 都保持。按正文长度实减合计 200436 字符，等于 ledger 27 条结果（15 次压缩含的修剪＋12 次 pruned-only）的 `prunedChars` 合计；**这是字符数，不是 token**。冻结末活动面 29 个节点，助手内嵌 15 个唯一调用、14 个唯一结果，没有“有结果无调用”，唯一未闭合的调用仍在活动面。

### 未证实与不宣称

- **摘要语义已抽检，不能报“全过”。** 16 份全文（冻结 15＋生产 1）逐份读过，七节结构 16/16、第七节只留旧数字警告 16/16、汉字数 839～1483 都低于约 2500。身份、塘主硬约束、关键路径、接续待办和“没证到什么”总体保留得好；生产摘要抽查的具体事实与它所压旧段有原始记录依据。但发现：① 11 份把“旧窗没更新／HMR 没拾起／重启才生效”说成确定的因果，后续定稿明确重载机制未定位，这是把推断写成结论；② 冻结第 1 份把插件给摘要器的“只输出底账”误记为“用户最新指令”；③ 后期摘要堆了较多很快过期的探针行号与账本计数，字面没超但信息密度差。审阅者是汛本人同一模型，不是外部盲评，也没逐句复核全部事实。详见 `tmp/compaction-probe/semantic-review/semantic-audit.md`；冻结 14、15 关于旧窗 c0278a 普通回合的旁证与原始日志抽查相符。
- **正式阈值的实机触发已补到一次；普通回合只观察到退回行为，库存压缩实压未验。** 冻结账本里的 15 次真实压缩仍全在临时 45000 / 6000 下发生；另份生产快照补到了 f13 窗在 200000 / 15000 下的 1 次 `pruned-only` 和随后 1 次 `compaction`，不并进冻结账本，也不把一次触发扩成所有场景都通过。f13 后续普通 turn 无潮汐 check/armed，但当前上下文 182299 远低于库存默认阈值 727040；不能把“退回行为已看到”扩成“库存默认压缩实机压过”。
- **重载由哪一步起效未定位。** 预设修订在创建时固定：旧窗仍读旧值，要新值须看新窗；但本轮没有把 HMR、插件管理器重载或重启中的哪一次确认成生效机制。安装回执不能替代窗口自身写下的 threshold。
- `tmp/xun-compaction/ledger.jsonl` 是仍在增长的活账；上面“15 次”等冻结计数只指 `tmp/compaction-probe/final-ledger.jsonl` 和 `final-snapshot.zstd`。`production-threshold-evidence.json` 是 22:53 的首次读取记录，不并进冻结账本；23:58 的生产触发复核另见 `production-live-audit-report.json`，普通轮复核见 `ordinary-turn-audit.md`／`ordinary-turn-evidence.json`（复算 `ordinary-turn-audit.mjs`）。注意活会话 zstd 是多帧串联，整文件直接过一次 `zstdDecompressSync` 只会得到首帧；复核件已逐帧解并重新封为单帧 `production-live-decoded.zstd`，普通轮后的新件为 `production-ordinary-raw.zstd`／`production-ordinary-decoded.zstd`。

> 早先的离线依据仍成立但不代替上述实机证据：核心单测 10/10、引擎离线探针 4/4；真实 Cordis Context + stub 服务的挂载／卸载通过。复算入口为 `tmp/compaction-probe/final-audit.mjs`，报告为 `tmp/compaction-probe/final-audit-report.json`。

## 它做什么

- **替换哪里**：只改标准预设（`preset-standard`）里 `compaction` 隔离组的那一个引擎行——把 `@deepseek-ai/dsh-compaction-basic` 换成 `dsh-xun-compaction`。其它工具、提示词、预设设置原样照抄当前安装的 0.3.0-rc.4 标准预设。
- **非打牌回合**：`compactIfNeeded` 直接走 `super`。阈值、保留比例、摘要 prompt、重试和溢出恢复全部是 compaction-basic 的出厂默认；等于没变。
- **打牌回合**：按“当前这一回合”识别，不是给整个会话永久打标。识别到之后：
  1. 用 `ctx.tokenMeter.measure(session)` 的 `totalTokens` 看总量；默认 **200,000** 才动手。
  2. 超过后先按标准预设原有配置跑一次 `toolResultPruner`（只修过大的工具结果）；还不够再继续。
  3. 选最老的一段可压区间：保留末尾至少 `retainTokens`（默认 **15,000**）的原文，不动 node 0 的 system 消息，不拆散 tool call / tool result 配对（`toolPairingBalancedBefore`）。
  4. 走 compaction-basic 原本的持久化事务：`compaction/start → 调模型 → compaction/summary → 替换 user/message → compaction/end`。锁、取消、整面稳定性校验、缩小校验、补全配对全部继承，不另造机制。
  5. 摘要改用**结构化底账**指令（任务与目标 / 硬约束与偏好 / 已验证事实与规则 / 失败尝试与报错特征 / 未决假设与下一步 / 要保留的资源与承诺 / 牌局状态提示）；明确禁止编造、要求区分“未证实”、旧底账只更新不照抄，并强调**牌局数字一律现读 SpireLink，不听旧值**。上限 `maxSummaryTokens` 默认 24,000（含推理；样本里 maxTokens=65536 时输出曾用到 9,925 tok，12,000 太贴边，故放宽到 24,000 防截断；正文要求约 2,500 字以内）。
  6. 一次不够且还超阈值，最多再压一次（`maxRounds` 默认 2）。
- **旧推理去哪了**：旧的 assistant 推理仍在被替换的那段旧历史里，随整段一起被底账取代——不是单独做“只删推理、保留全部旧消息”的规则剪枝。后者（单独剪旧推理）v0.1 未实现。
- **溢出兜底**：打牌回合里若刚好撞上 provider 的上下文溢出，仍交给 compaction-basic 的 `context-overflow` 恢复路径，最大可用范围压缩后重试；摘要仍用底账提示。

## 怎么识别“打牌回合”

只认**当前 turn**（最近一个 `turn/start` 之后）：

- 任一 `tool/call` 的名字带 `sts2`；或工具是 `pwsh` / `bash` / `shell` / `run_code` 等执行类，参数里出现：
  `sts2_h.py`、`sts2-play`、`:15526` / `:15527`、`/api/v1/multiplayer` / `singleplayer`、`SlayTheSpire2`、`Slay the Spire 2`、`杀戮尖塔`；
- 或者当前回合里有一条**很短、很直接**的人工指令，如「打牌」「来打牌吧」「继续打牌」「爬塔」「开一局」「再来一局」。

故意**不认**：读 skill 文件、glob/grep 搜 `sts2` 文件、讨论插件时提到“打牌”、或单独一个 `sts2mcp` 字样。这样开发/聊插件的普通会话不会被误判。

**打完牌怎么退回默认**：下一回合只要没有上面的信号，`detectCardPlay` 返回 false，引擎就回到 `super` 的默认策略。不是改全局配置，也没有“关开关”这一步需要手动做；什么都不用恢复。

## 可观测

会话 header 的 `cwd` 下追加 JSONL：`tmp/xun-compaction/ledger.jsonl`。每行有 `kind`：

- `check`：打牌回合的每次自动压力检查（`tokens`、`threshold`、命中的 `reason`、`prePrune`）
- `armed`：本回合第一次确认是打牌回合（看 `tokens` 离 200k 多远，也记 `prePrune`）
- `compaction`：一次压缩的 `beforeTokens` / `afterTokens` / `savedTokens` / `shadowedNodes` / `shadowedTokenCount` / `summaryChars` / `summaryPreview` / 摘要调用的 `provider` `model` `maxTokens` `usage` / `prunedChars` / `prePrune`
- `pruned-only`：只靠工具结果修剪就降到阈值以下
- `no-safe-range`：超阈值但没有可安全压缩的区间（例如只有一整块不可拆的历史）
- `error` / `prune-error`：失败摘要（不会中断这一回合）

日志只是旁路；模型看到的是会话日志里真正的 compaction 检查点。

## 配置

在插件包自己的 `cordis.patch.yml` 里，`xun-compaction` 行的 `config.tide`：

```yaml
tide:
  enabled: true            # false → 所有回合都走库存默认，等于关掉潮汐
  prePrune: false          # v0.2 候选：压力路径先不跑库存工具结果修剪，直接摘要；省略时按旧行为 true
  triggerTokens: 200000    # 打牌回合的 totalTokens 阈值
  retainTokens: 15000      # 末尾至少保留多少 tok 原文（约最近 10 步）
  maxSummaryTokens: 24000  # 一次底账摘要请求的输出上限（含推理；防截断）
  maxRounds: 2             # 单次 pre-step 最多压几轮
```

`config` 里也接受 compaction-basic 的那些字段（`thresholdRatio` 等）——它们只影响非打牌回合的默认策略，建议留空，就是出厂默认。

调整示例（在 profile 的 `cordis.patch.yml` 里覆盖**整个** `preset-standard` 太啰嗦；本插件是本地包，改的是本包 `cordis.patch.yml` 的数值）。改完要让运行中的预设重新加载，再**新开会话**看该窗的 `check`／`armed` 是否记下新值；旧窗沿用创建时的修订。本轮只证实新窗读到了盘上的正式值，没有定位是哪一种重载操作使它生效：

```yaml
# 在 plugins/dsh-xun-compaction/cordis.patch.yml 中 xun-compaction 行
# 把 triggerTokens 调成 150000、retainTokens 调成 12000 即可。
```

## 回滚

停用或卸载 `dsh-xun-compaction` 这个 bundle（Plugins 页面或 `plugin_manager`）。设计上撤掉它的 patch 后，`preset-standard` 回到 `@deepseek-ai/dsh-web-app` 出厂的 `compaction-basic` 行；本轮只核了安装／卸载回执和预设修订内容，没有把实时回退当作实机验收。已开的会话按创建时固定的修订走，改完要新开会话验证。把 `tide.enabled` 设为 `false` 也只对读到该值的会话有效（这些回合走 `super`），同样不能让旧窗原地换引擎。

## 维护与已知边界

- `cordis.patch.yml` 是**生成文件**：`tools/build-preset-patch.mjs` 读运行中安装的 `dsh-web-app/presets/standard.patch.yml`，只把 `compaction-basic` 那两行替换成本插件。**DSH 升级后**（预设内容可能变）重跑：

  ```powershell
  $env:ELECTRON_RUN_AS_NODE='1'
  & $env:DSH_NODE_EXECUTABLE plugins\dsh-xun-compaction\tools\build-preset-patch.mjs
  ```

  看懂 diff、确认行号/新插件还在预设里，再重新安装或重载，并开新窗看实际的 threshold。版本固定在 0.3.0-rc.4 的标准预设快照。
- 子类依赖 compaction-basic 的受保护 `summarize` 钩子和内部 `answeredRoute`（按调用时的 `agent` 决定摘要路由）；这些随 DSH 版本可能变。升级后要实测一次打牌回合。
- 识别是启发式：真在打牌会话里运行 `sts2_h.py` 才会命中；如果你换了别的出牌脚本名，记得把关键词加进 `lib/core.mjs` 的 `CARD_ARG_PATTERNS`。
- 牌局状态永远以对局接口为准——底账明确不存数字状态。
- 还没做“规则剪旧推理、保留旧消息”的轻量层；现在只有“选旧段→模型底账替换”的一次重建。

## 文件

- `index.js` — `XunCompactionEngine`（继承 `BasicCompactionEngine`，覆写 pressure 策略与 `summarize`）
- `lib/core.mjs` — 配置校验、打牌检测、保尾区间选择、底账提示词（无 DSH 依赖，可单测）
- `cordis.patch.yml` — 标准预设覆盖（生成）
- `test/core.test.mjs` — 10 条离线单测（含 `prePrune` 默认/显式/类型校验）
- `tools/build-preset-patch.mjs` — 从安装包重新生成 patch
- `locale/{zh,en}.json`、`icon.svg` — 插件管理器里显示的元数据和图标
