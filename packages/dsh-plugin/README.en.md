# dsh-plugin-zhuangji — PC Build Assistant

Helps people who are **not** hardware experts settle on a PC build quickly: paste a parts list,
get an evidence-backed audit instead of a pile of specs to compare yourself.

A plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).

---

## What it does

| Feature | Description | Status |
|---|---|---|
| **F3 Build audit** | Point out hard failures (won't fit / won't boot), risks, and **what we could not verify** | ✅ Available |
| **F2 Build comparison** | Compare two builds, condition-based advice, upgrade paths | ✅ Available |
| **F1 Budget build** | Generate a build from requirements and a budget | ✅ Available |

**What it deliberately does not do**: invent prices, rank channels, score brands, or output a
0–100 quality score. F3 does not inspect prices; F1 may use only current prices returned by DSH
tools or confirmed by the user. Scores without authoritative failure-rate data are false precision
— worse than admitting we don't know.

**Principle**: every factual judgement (compatibility, power, dimensions) is computed by
deterministic rules. The model only parses natural language and explains results. Missing data is
reported as missing — never guessed.

---

## Install

Requires DSH desktop (`0.2.0-rc.2` verified) plus Node.js and pnpm.

```bash
pnpm install
pnpm --filter dsh-plugin-zhuangji build
dsh plugin --profile desktop add D:\dsh-zhuangji\packages\dsh-plugin
```

Restart DSH. The plugin manager should show a **装机辅助 / PC Build Assistant** card.
Activation logs `zhuangji activated: dsh-plugin-zhuangji@1.6.0`.

> Distribution: available as a GitHub Release asset.

---

## Usage

Start a session, paste a parts list, and ask:

> audit this build for me

The skill guides the model to convert the list into a structured build and call `zhuangji_audit`.
If there is no list yet, it asks four things at once: budget (incl. monitor/peripherals?), use case,
parts to reuse, hard preferences (colour, noise, small case, brands to avoid).

### Reading the output (three projections)

By default you get the **conclusion layer**: one-line verdict, key reasons, risks, and questions you
can copy straight to a seller. Ask for details to expand the **data layer** (per-part comparison,
violations), or for "why" to expand the **evidence layer** (rule ids, source grades, coverage gaps).

> "Data missing" and "source not authoritative enough" are reported separately — they are different
> problems with different remedies.

---

## Data & freshness

| Item | Detail |
|---|---|
| Catalogue | **No SKU catalogue is shipped.** Runtime specs come only from locatable user declarations and `zhuangji_verify_spec` receipts backed by a freshly fetched page, target raw text, and verbatim quote |
| Completeness | Missing required fields surface as "data missing / cannot judge"; they are never filled in by guesswork |
| Test fixtures | Upstream OpenDB snapshots under `fixtures/` and `packages/core/test/fixtures/` are for development only and never enter the package (**CC BY-NC-SA 4.0**) |
| Prices | Current prices/estimates only; no historical price charts or unreturned prices |

---

## Known limitations

| Item | Status |
|---|---|
| Real OEM parts lists | Specs must be confirmed from the official page or the seller; unavailable fields stay unresolved instead of being approximated |
| F2 / F1 live evaluation | Implemented; live DSH acceptance still has to be verified per scenario |
| Prices | Current prices/estimates only; no historical curves |
| Chinese series names | Coverage is incomplete; unregistered series are rejected instead of approximated |
| Quality scores / brand rankings / channel advice | **Out of scope by design** |

---

## License

| Scope | License |
|---|---|
| Code (`packages/`, `tools/`) | MIT |
| Catalogue data (`packages/core/data/`) | **CC BY-NC-SA 4.0** |

See `data/NOTICE.md` for attribution and the changes we made.

---

## Development

```bash
pnpm -w typecheck && pnpm -w lint && pnpm -w test
```
