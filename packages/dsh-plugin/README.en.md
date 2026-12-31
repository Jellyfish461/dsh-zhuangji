# dsh-plugin-zhuangji — PC Build Assistant

Helps people who are **not** hardware experts settle on a PC build:
**F3 build audit · F2 build comparison · F1 budget-based build routes**.

v3.0 is a **thin tool surface plus an editable skill**:

- The plugin registers only three stateless deterministic tools:
  `zhuangji_audit`, `zhuangji_compare`, and `zhuangji_build`.
- It registers one editable default `zhuangji` skill that describes workflow and
  explanation style only.
- Web, product, specification, and price retrieval is performed by DSH host tools
  (computer use, `web_search` / `web_fetch`) and by asking the user.
- Compatibility, budget arithmetic, bundle accounting, candidate ranking, and rule
  evaluation are all deterministic `core` code.

The plugin does not own login sessions, cookies, browser profiles, CUA bridges, platform
adapters, or purchasing state machines. It never submits orders, pays, enrolls in
memberships, or modifies accounts.

## Current shape (v3.0.1)

| Component | Purpose |
|---|---|
| `zhuangji_audit` | F3 audit: validate a lightweight Build and return rules, budget, gaps, and unverified observations |
| `zhuangji_compare` | F2 comparison: isolated A/B observations, per-part diffs, conditional advice, upgrade paths |
| `zhuangji_build` | F1 budget routes: deterministic pruning, lowest-offer selection, bundle accounting, 1–3 routes |
| `zhuangji` skill | Editable workflow instructions; users may modify, replace, or add their own skill |
| Catalogue | **No SKU catalogue is shipped.** Specs and prices come only from caller observations or user input |

All three tools are stateless, have no fixed call order, and return missing data as `null`,
`CoverageGap`, or `unverified`.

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
dsh plugin --profile desktop add ../../dist/dsh-plugin-zhuangji-3.0.1.tgz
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
