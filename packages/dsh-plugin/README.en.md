# dsh-plugin-zhuangji — PC Build Assistant

A PC build plugin for people who are not hardware experts. It helps you understand a build, compare two options fairly, and turn a budget into a machine you can actually buy—while keeping the evidence and unknowns visible.

## Three core capabilities

### Check a build

Paste in a parts list and get the compatibility problems, power and clearance risks, budget status, and missing details that still need confirmation.

Results are split into conclusions, data, and evidence, so you can start with the verdict and drill into the rules and source values. Tool: `zhuangji_audit`.

### Compare two builds

Put two builds on the same footing and see where the price difference actually goes: which upgrades are worth it, which changes are redundant, and how much room each option leaves for future upgrades.

Unknowns never become a fake tie. The comparison keeps conditional advice: what has to be true to choose A, what has to be true to choose B, and which facts are still missing. Tool: `zhuangji_compare`.

### Build to a budget

Describe the use case, budget, existing parts, and preferences. The plugin combines them with candidates and prices retrieved by DSH to produce one to three adjustable build routes.

Each route explains part choices, budget usage, compatibility checks, and unverified items; you can keep adjusting price, appearance, or performance and ask for a new result. Tool: `zhuangji_build`.

## How it works

- All three tools are stateless deterministic code, with no session binding or fixed call order.
- Prices, budget arithmetic, compatibility, bundle accounting, candidate ranking, and rules are computed by `core`.
- Web, product, specification, and price retrieval is handled by DSH host tools (computer use, `web_search` / `web_fetch`) and by asking the user.
- The plugin registers an editable default `zhuangji` skill that describes workflow and explanation style only.
- Missing data is returned as `null`, `CoverageGap`, or `unverified`; nothing is guessed or silently skipped.
- The plugin does not own login sessions, cookies, browser profiles, CUA bridges, platform adapters, or purchasing state machines. It never submits orders, pays, enrolls in memberships, or modifies accounts.

## Current shape (v3.0.2)

| Component | Purpose |
|---|---|
| `zhuangji_audit` | Build check: validate a lightweight Build and return rules, budget, gaps, and unverified observations |
| `zhuangji_compare` | Build comparison: isolated A/B observations, per-part diffs, conditional advice, upgrade paths |
| `zhuangji_build` | Budget routes: deterministic pruning, lowest-offer selection, bundle accounting, 1–3 routes |
| `zhuangji` skill | Editable workflow instructions; users may modify, replace, or add their own skill |
| Catalogue | **No SKU catalogue is shipped.** Specs and prices come only from caller observations or user input |

The three tools can be used independently or combined as needed; missing information is always
made explicit.

## Install (DSH desktop)

Supported hosts: DSH `0.3.0-rc.3` (Cordis `4.2.1`) and DSH `0.4.0-rc.2` (Cordis `4.3.0`).

```bash
pnpm install
pnpm --filter dsh-plugin-zhuangji build
dsh plugin --profile desktop add D:\dsh-zhuangji\packages\dsh-plugin
```

Or pack first:

```bash
pnpm --filter dsh-plugin-zhuangji build
cd packages/dsh-plugin
pnpm pack --pack-destination ../../dist
dsh plugin --profile desktop add ../../dist/dsh-plugin-zhuangji-3.0.2.tgz
```

Restart DSH and confirm that the plugin manager shows **PC Build Assistant** and only the
three tools above are registered.

`node tools/check-pack.mjs` guards the packed file list, manifest fields, locales, data
files, and v3.0 exclusions (no session/receipt/CUA bridge or bundled SKU catalogue).

## Observations

`ObservedOffer` fields:

`platform`, `store`, `url`, `model`, `sku`, `priceCents`, `stock`, `specs`, `sourceQuote`,
`observedAt`.

- Amounts are integer cents (`Cents`); missing values must be `null`.
- `sourceQuote` should be a verbatim page excerpt and `observedAt` an ISO 8601 timestamp.
- Missing URL, timestamp, or quote is still accepted but explicitly listed in `unverified`.
- `zhuangji_build` selects the lowest non-excluded observed price deterministically and counts
  each `bundleId` once.
- Inputs are treated as caller-provided data; the plugin does not claim independent source
  verification and never invents prices or specifications.

## Development

```bash
pnpm -w typecheck
pnpm -w lint
pnpm -w test
pnpm --filter dsh-plugin-zhuangji build
node tools/check-pack.mjs
```

## License

Code (`packages/`, `tools/`): MIT. Catalogue/evidence data under `packages/core/data/`:
see `data/NOTICE.md`.
