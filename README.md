# Xun's Context Tide · `dsh-xun-compaction`

A context-compaction policy for DeepSeek Harness (DSH) that comes in with the tide — **only on card-play turns** — and leaves ordinary turns on the stock DSH path.

Built for DSH `0.3.0-rc.4` and `0.3.0-rc.5`. Version `0.2.1`. Experimental.

> **TL;DR** — On a card-play turn, once measured context passes an absolute token threshold (200k by default), this bundle replaces an older span with a structured "ledger" summary and keeps a recent verbatim tail (~15k tokens). The next ordinary turn automatically returns to DSH's stock compaction policy.

## Why

Playing a long game through an LLM session is a special workload: lots of tool traffic, decisions that must survive long-running game state, and a strong incentive to keep the provider's prefix cache intact. Generic compaction is built for a general-purpose session; this bundle is built for that one workload.

On card-play turns, this bundle:

- triggers on measured total context, not only on a ratio of the model window;
- keeps a recent verbatim tail and rewrites an **older** span to a compact structured ledger;
- tells the summarizer what is fact, what is unverified, which mistakes were already tried, and which constraints must not be lost;
- keeps volatile game state out of the ledger — the summary is told to re-read the live game interface instead of trusting old numbers;
- skips the stock tool-result pre-pruner on this path (`prePrune: false` in the shipped preset), because rewriting old tool results before summarising can invalidate the provider's prefix cache. The motivation is cache economy; this repository makes no guaranteed token-savings claim.

The name is *Xun's Context Tide* (汛的上下文潮汐). Xun is the companion this engine was originally written for. Tide goes out: ordinary turns use stock DSH compaction. Tide comes in: card-play turns use the ledger policy.

## Requirements

- DeepSeek Harness Desktop with the `standard` agent preset. Originally developed and tested against **`0.3.0-rc.4`**; `0.2.1` also loads on `0.3.0-rc.5` (the compaction APIs this bundle uses are the same in both).
- The hook points this bundle overrides are DSH internals. A DSH upgrade may break it; see [Maintenance](#maintenance).

This is not a general-purpose summarizer. It does one thing: selectively change compaction on card-play turns.

## Install

With the DSH CLI:

```sh
dsh plugin add git+https://github.com/GUAGUAYYDS/dsh-xun-compaction.git
```

Or from a local checkout:

```sh
dsh plugin add /path/to/dsh-xun-compaction
```

Then restart DSH or start a **new session**. Preset revisions are fixed when a session is created, so existing sessions keep the compaction engine they were created with.

For a low-risk trial, read [Configuration](#configuration) first and lower `triggerTokens` in a throwaway session. Rollback: disable or remove the `dsh-xun-compaction` bundle (or set `tide.enabled: false`) and start a new session.

## What it does

`dsh-xun-compaction` is a DSH bundle. Its `cordis.patch.yml` replaces exactly one row in the standard preset's `compaction` group: the engine `@deepseek-ai/dsh-compaction-basic` becomes `dsh-xun-compaction`, with the tide configuration below. Everything else in the preset is generated from the shipped standard preset.

### Ordinary turns

`compactIfNeeded` goes straight to the parent `BasicCompactionEngine` implementation. Thresholds, retention, prompt, retries and overflow recovery are stock DSH behaviour. Nothing is changed.

### Card-play turns

When the **current turn** is recognised as a card-play turn:

1. Measure the session with `ctx.tokenMeter.measure(session)`.
2. If measured `totalTokens` is below `tide.triggerTokens` (default **200,000**), do nothing.
3. If `tide.prePrune` is true, run the stock tool-result pruner first. With the shipped `prePrune: false`, skip straight to the ledger summary.
4. Pick the oldest safe span that leaves at least `tide.retainTokens` (default **15,000**) worth of recent context verbatim. The initial system message is never included, and tool-call/tool-result pairs are never split.
5. Summarise that span through DSH's normal compaction transaction (`compaction/start` → model call → `compaction/summary` → replacement → `compaction/end`), using the structured-ledger instruction and a cap of `tide.maxSummaryTokens` (default **24,000**, reasoning included).
6. Repeat while still above the threshold, up to `tide.maxRounds` (default **2**) rounds.

Provider-confirmed context overflow keeps the stock maximal-recovery path; on a card-play turn its summary still uses the ledger instruction when the turn is recognised as card-play.

### The structured ledger

Instead of a generic conversation recap, the summarizer is asked for seven sections:

1. Task and goal
2. Hard constraints and preferences
3. Verified facts and rules
4. Failed attempts and their error signatures
5. Open hypotheses and next steps
6. Resources and commitments to preserve
7. Game-state note (re-read the live interface; old numbers are not authoritative)

The instruction also requires that unverified claims stay labelled unverified, that correlation is not written up as cause, that stale debugging noise is left out, and that if an older `<compacted-summary>` exists, only still-true facts are carried forward and updated by newer evidence.

The summary prompt is currently written in Chinese, aimed at the Chinese-speaking Slay the Spire 2 sessions this bundle was built for. The trigger/protocol is language-agnostic; see [Limitations](#limitations).

## How a "card-play turn" is recognised

Only the **current turn** is inspected: events are scanned backwards from the newest event until a `turn/start` is reached. If the newest turn has no card-play signal, the tide goes out and the stock policy runs. No manual toggle is needed between turns.

A turn counts as card-play when any of these appears inside it:

- a tool call whose **name contains `sts2`** (for example `mcp__sts2__play_card`);
- or an execution-style tool (`pwsh`, `bash`, `shell`, `terminal`, `exec`, `run_code`, `run_script`, `run_command`) whose arguments contain a strong game marker:
  - `sts2_h.py`, `sts2_helper`, `sts2_play` style helper names;
  - ports `:15526` or `:15527`;
  - `/api/v1/multiplayer` or `/api/v1/singleplayer`;
  - `SlayTheSpire2`, `Slay the Spire 2`, or `杀戮尖塔`;
- or a very short direct user command unmistakably asking to play cards, such as `打牌`, `来打牌吧`, `继续打牌`, `爬塔`, `开一局`, `再来一局`, `杀戮尖塔`, or `slay the spire 2`.

Reading or grepping the plugin's own source, or merely discussing card play, does **not** count as a card-play turn. The heuristic is intentionally narrow: if you drive the game through a differently named helper that has none of those markers, add its pattern to `CARD_ARG_PATTERNS` in `lib/core.mjs`.

## Configuration

Tide settings live under the `config.tide` block of the `xun-compaction` row in `cordis.patch.yml`:

```yaml
tide:
  enabled: true            # false → every turn uses stock DSH compaction
  prePrune: false          # shipped default: skip tool-result pre-prune on the card-pressure path
  triggerTokens: 200000    # absolute totalTokens threshold on card-play turns
  retainTokens: 15000      # keep at least this many tokens of recent context verbatim
  maxSummaryTokens: 24000  # output cap for one ledger summary (includes reasoning)
  maxRounds: 2             # max compactions per pressure check (1–4)
```

Notes:

- All numeric fields must be positive integers; `retainTokens` must be smaller than `triggerTokens`; `maxRounds` must be at most 4.
- `enabled: false` disables the tide policy and delegates to stock compaction on card-play turns too.
- If you write a fresh `config` of your own and omit `prePrune`, the engine schema default is `true` (the v0.1 behaviour). The shipped `cordis.patch.yml` explicitly sets `false`.
- The engine's top-level config also accepts the inherited `compaction-basic` fields (`thresholdRatio`, `headroomTokens`, `retainRatio`, `summarizationProvider`, `summarizationModel`, `maxTokens`, `compactionRetries`, `maxOverflowRetries`, `modelPolicies`, `auto`). Those govern the stock path / overflow recovery and stock summarisation; leave them unset for DSH defaults. Do not confuse top-level `retainTokens` with `tide.retainTokens`.
- Edit this bundle's own `cordis.patch.yml` before enabling the bundle, then start a new session so the session's fixed preset revision picks up the values. A live session keeps the revision it was created with.

## Observability

On recognised card-play turns, the engine appends one JSON object per line to:

```text
<session cwd>/tmp/xun-compaction/ledger.jsonl
```

`kind` values:

| kind | meaning |
|---|---|
| `check` | a pressure check on a card-play turn: measured `tokens`, `threshold`, `retainTarget`, hit `reason`, `prePrune` |
| `armed` | first card-play check in a turn (records the session's starting distance to the threshold) |
| `compaction` | one compaction: before/after/saved tokens, shadowed node count, summary characters and preview, model/usage, `prunedChars`, `prePrune`, compaction id |
| `pruned-only` | the pre-summary pruner alone got under threshold (`prePrune: true` path) |
| `no-safe-range` | above threshold, but no safe balanced span exists to rewrite |
| `error`, `prune-error` | a failure record; a summarisation failure does not break the turn |

Logging is best-effort and never throws into a turn. The ledger is diagnostics, not model input; the model only sees the real compaction checkpoint in the session log. `summaryPreview` may include a snippet of summarised content, so treat the ledger as session-sensitive. Disable the bundle if you do not want the file written.

## Maintenance

`cordis.patch.yml` is **generated** from the installed DSH standard preset. When DSH changes its preset layout, regenerate it from the new installation, inspect the diff, and run a real card-play session again:

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
$env:DSH_INSTALL_DIR = '<install dir: its sibling dsh-web-app/presets/standard.patch.yml must exist>'
$env:DSH_NODE_EXECUTABLE = '<node executable>'
node tools/build-preset-patch.mjs
```

The builder also accepts temporary tuning env vars: `XUN_TIDE_TRIGGER_TOKENS`, `XUN_TIDE_RETAIN_TOKENS`, `XUN_TIDE_MAX_SUMMARY_TOKENS`, `XUN_TIDE_MAX_ROUNDS`, `XUN_TIDE_PRE_PRUNE`. Regenerate without them to restore the shipped defaults.

Compatibility notes:

- `index.js` subclasses `@deepseek-ai/dsh-compaction-basic` and relies on its protected `summarize` hook, `answeredRoute`, and the stock durable compaction transaction. `package.json` declares `engines.dsh: ^0.3.0-rc.4` (and the `@deepseek-ai/dsh-*` peer ranges match `0.3.0-rc.4` and `0.3.0-rc.5`). It still reaches into DSH internals, so check this declaration again after any later DSH upgrade.
- Heuristic detection only sees what the session log contains. If your client names the game tool differently, extend `CARD_ARG_PATTERNS` / `EXEC_TOOL_PATTERN` in `lib/core.mjs`.
- No lightweight "drop old reasoning only" layer is implemented; compaction now is a span → ledger replacement.
- This repository contains no model, API key, or game bridge. You need your own DSH setup and whatever game/MCP bridge you use.

## Development

```sh
node --test test/core.test.mjs   # 10 offline unit tests
```

The tests cover config defaults/validation, card-signal detection, current-turn-only behaviour, tail selection with tool-pair boundaries, the ledger prompt sections and preview helpers.

```text
index.js                      XunCompactionEngine (extends BasicCompactionEngine)
lib/core.mjs                  pure helpers: config, detection, range selection, ledger prompt
cordis.patch.yml              generated standard-preset override
locale/{en,zh}.json           DSH plugin-manager metadata
icon.svg                      plugin icon
test/core.test.mjs            offline unit tests
tools/build-preset-patch.mjs  regenerate cordis.patch.yml from the installed DSH preset
```

## Status and limitations

- Experimental, early version. The engine touches DSH internals that may change between releases.
- The ledger prompt is Chinese and tuned for card-play sessions involving Slay the Spire 2; detection hints are mostly Chinese/English game names. Other languages or games will need edits.
- Heuristic recognition can miss unusual tool names/arguments or misclassify an unusual message; it errs toward leaving the stock policy in place.
- During development, the author observed quality issues in early ledger summaries (overconfident causal claims, stale debugging details). The prompt was tightened for those cases, but summaries are model output: verify important facts before relying on them.

## License

[MIT](LICENSE).

## Changelog

- `0.2.1` — Fix the DSH compatibility declaration for `0.3.0-rc.5`: the code is unchanged from 0.2.0, but the old exact `0.3.0-rc.4` peer pins made the plugin manager show `incompatible-version` on rc.5. Added `engines.dsh: ^0.3.0-rc.4` and widened the peer ranges. Offline tests still 10/10.
