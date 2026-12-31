<p align="center">
  <img src="apps/web/public/social-card.svg" alt="Ally — hosted web accessibility audits" width="720">
</p>

<p align="center">
  <a href="https://github.com/Andersseen/ally/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Andersseen/ally/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/Andersseen/ally/actions/workflows/deploy-cloudflare.yml"><img alt="Deploy" src="https://github.com/Andersseen/ally/actions/workflows/deploy-cloudflare.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-17695D"></a>
  <img alt="Node >=22.12" src="https://img.shields.io/badge/node-%E2%89%A522.12-17695D?logo=node.js&amp;logoColor=white">
  <a href="https://ally-audit-web.pages.dev"><img alt="Live demo" src="https://img.shields.io/badge/demo-ally--audit--web.pages.dev-17695D?logo=googlechrome&amp;logoColor=white"></a>
</p>

# Ally

An experimental, open-source **accessibility audit orchestrator** for developers.

Ally runs several independent open-source accessibility engines against a page,
normalizes what they report into one model, deduplicates their overlapping
findings, and produces a developer-friendly report. The engines do the
detecting; Ally does the orchestrating, normalizing, deduplicating and
reporting.

<p align="center">
  <img src="docs/screenshots/report.png" alt="An Ally report showing an Automated Accessibility Score of 55/100, engine coverage 4/4, and findings broken down by severity and classification" width="760">
  <br>
  <sub>The static report every audit produces — <code>pnpm ally &lt;url&gt;</code> or the hosted dashboard.</sub>
</p>

> **Status: Level 1 (local) is a usable personal auditing MVP** — four
> engines run, a keyboard analyzer runs, findings are deduplicated and
> scored, and the whole thing renders as one static report. **Level 2
> (hosted) is deployed** at [ally-audit-web.pages.dev](https://ally-audit-web.pages.dev):
> sign in, submit a URL, the job runs through a queue and a standalone
> runner, and the report is viewable — proven end to end by an integration
> test against real Chromium and the real pipeline
> (`apps/worker/src/hosted-flow.test.ts`). See
> [Hosted (Level 2)](#hosted-level-2) and
> [What is not built yet](#what-is-not-built-yet).

## Contents

- [What Ally does not claim](#what-ally-does-not-claim)
- [Requirements](#requirements)
- [Getting started](#getting-started)
- [Hosted (Level 2)](#hosted-level-2)
- [The pipeline](#the-pipeline)
- [Architecture](#architecture)
- [Deduplication](#deduplication)
- [Automated Accessibility Score](#automated-accessibility-score)
- [Keyboard analysis](#keyboard-analysis)
- [Commands](#commands)
- [Testing](#testing)
- [What is not built yet](#what-is-not-built-yet)
- [Licensing](#licensing)

## What Ally does not claim

Automated testing **cannot** establish WCAG conformance. Published research and
the vendors of these engines agree that automated checks catch only a fraction
of accessibility barriers — the rest requires human judgement.

So Ally deliberately reports:

- **automated accessibility audits**, not certification;
- **findings** and **evidence**, not compliance percentages;
- **AI-assisted review notes**, never AI certification;
- **manual review required**, wherever automation cannot decide.

An audit with zero findings is not evidence that a page is accessible. Ally will
not tell you that you are "WCAG compliant", because it cannot know. The one
number it does produce is called the **Automated Accessibility Score**, and the
report states what it is not every time it shows it.

## Requirements

- Node.js 22.12 or newer
- pnpm 10

## Getting started

```bash
pnpm install
pnpm e2e:install     # one-time browser download for Playwright
pnpm check           # format, lint, typecheck, unit tests, build, e2e
```

Audit a page:

```bash
pnpm build
pnpm ally https://example.com
```

> `pnpm audit` is a built-in pnpm command and cannot be shadowed by a workspace
> script, so Ally's command is `pnpm ally`. Inside a package you can also run
> the binary directly: `pnpm exec ally https://example.com`.

That runs the whole pipeline and prints a summary:

```text
Auditing https://example.com/ …
  ✓ axe-core            2 findings
  ✓ IBM Equal Access    3 findings
  ✓ Siteimprove Alfa    4 findings
  ✓ QualWeb             3 findings
  ✓ keyboard            1 tab stops, 0 warnings

Ally audit complete

  URL                 https://example.com/
  Score               56 / 100  (Automated Accessibility Score v2)
  Engines             4/4
  Raw findings        12
  Unique findings     12
  Keyboard warnings   0

Report
  ./audit/report/index.html
```

And writes one audit artifact:

```text
audit/
├─ raw/
│  ├─ axe-core.json           untouched engine output
│  ├─ ibm-equal-access.json
│  ├─ alfa.json
│  ├─ qualweb.json
│  └─ keyboard.json
├─ audit.json                 normalized, deduplicated, scored Ally model
└─ report/
   └─ index.html              static Astro report
```

### Options

| Flag                | What it does                                    |
| ------------------- | ----------------------------------------------- |
| `--out <dir>`       | Where to write the artifact (default `./audit`) |
| `--only <ids>`      | Run only these engines, comma-separated         |
| `--no-keyboard`     | Skip the keyboard/focus analysis                |
| `--recommendations` | Add deterministic remediation guidance          |
| `--markup`          | Validate the HTML as served (needs Java 11+)    |
| `--ai-review`       | Collect bounded AI-assisted WCAG review tasks   |
| `--no-report`       | Write the artifact but do not build the report  |
| `--headed`          | Run Chromium with a visible window              |
| `--timeout <ms>`    | Navigation and interaction timeout              |

### Running audits from a browser

```bash
pnpm ally serve            # http://127.0.0.1:4330
```

A local page with a URL field. Submitting it runs the same pipeline, writes the
artifact to `audit/<host>-<timestamp>/`, and takes you to the generated report.
Previous audits are listed with their scores.

> **`ally serve` is local only.** It is bound to `127.0.0.1`, the host is not
> configurable, and it has no authentication. It opens a browser against any URL
> it is handed, which is a server-side request forgery primitive — do not expose
> it to a network.

The server depends on the report; the report knows nothing about the server.
That direction is deliberate: `@ally/report` stays a portable file you can email
someone, and it only stays that way as long as it never learns to run audits.

## Hosted (Level 2)

```text
sign in -> submit URL -> queued -> runner claims it -> engines run
  -> findings normalized/deduplicated/scored -> report viewable
```

Cloudflare (`apps/web` + `apps/worker`) is the control plane: sign-in, the
public API, D1 metadata, R2 artifacts. `apps/runner` is the execution plane:
in a Cloudflare Container, or on [a machine of yours](docs/mac-runner.md) that
asks for work, it runs the exact same pipeline described below, through
`@ally/audit-runner`, via `@ally/runner-core`. It never touches D1 or R2
directly, and it protects the hosted service from SSRF with a DNS-aware
proxy that every browser connection goes through (`@ally/net-guard`).

```bash
pnpm dev                                    # web + worker + real runner, in-process
pnpm --filter @ally/worker run test         # includes the real end-to-end flow
```

See [`docs/hosted-mvp.md`](docs/hosted-mvp.md) for the architecture and
[`docs/cloudflare-deployment.md`](docs/cloudflare-deployment.md) for what a
real deployment needs.

## The pipeline

```text
URL
 ↓  @ally/browser        launch Chromium, navigate
 ↓  engines              axe-core · IBM Equal Access · Alfa · QualWeb · HTML_CodeSniffer
 ↓  @ally/analyzer-keyboard   press Tab, observe focus
 ↓  optional diagnostics      Nu HTML Checker markup validation
 ↓  normalize            each adapter → one shared finding model
 ↓  deduplicate          one problem, one finding, many sources
 ↓  score                Automated Accessibility Score
 ↓  optional remediation deterministic recommendations
 ↓  WCAG coverage        local WCAG 2.2 A/AA dataset + Ally coverage map
 ↓  optional AI review   bounded semantic tasks, separate from findings/score
 ↓  @ally/reporter-json  audit.json + raw/
 ↓  @ally/report         static Astro report
```

A failing engine never fails the audit. `EngineRun` is a discriminated union of
`ok` and `failed`, the failure is recorded with its message and duration, and
the report shows it. A crashed engine reduces _coverage_; it never becomes a
finding and never lowers the score.

Markup validation and deterministic recommendations are optional. Nu HTML
Checker results are stored as a separate diagnostic and never affect the
Automated Accessibility Score. Recommendations are post-processing guidance
attached after deduplication; they do not add, remove or re-score findings.

AI-assisted review is optional and defaults off. It is not another
accessibility engine and it never changes the Automated Accessibility Score.
Ally first builds WCAG 2.2 A/AA coverage from a local versioned dataset, then
creates small semantic review tasks only where deterministic evidence leaves a
bounded judgement question, such as generic image alternatives or ambiguous
link text. The strongest positive AI outcome is "no concern detected", not
"pass" or "compliant".

An engine can also succeed _partially_. QualWeb is three independent rule sets
behind one name, and one rule throwing inside the page would otherwise take the
other two modules with it. Each module runs isolated, and a partial loss is
reported through `notes[]` — the CLI marks it `!` rather than `✓`, and the
report says the engine ran with reduced coverage. Returning fewer findings in
silence would misstate what the audit actually covered.

## Architecture

Dependencies point in one direction. The audit core never depends on the UI, and
never on a concrete engine.

| Package                   | Responsibility                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `@ally/core`              | Domain model, engine contract, dedup, scoring. No dependencies.                           |
| `@ally/wcag`              | Local WCAG 2.2 A/AA data, source manifest, guidance summaries, and Ally coverage map.     |
| `@ally/browser`           | Playwright/Chromium lifecycle and shared in-page DOM helpers.                             |
| `@ally/engine-axe`        | axe-core adapter.                                                                         |
| `@ally/engine-ibm`        | IBM Equal Access adapter.                                                                 |
| `@ally/engine-alfa`       | Siteimprove Alfa adapter.                                                                 |
| `@ally/engine-qualweb`    | QualWeb adapter.                                                                          |
| `@ally/engine-htmlcs`     | HTML_CodeSniffer adapter.                                                                 |
| `@ally/analyzer-keyboard` | Ally's own keyboard/focus analyzer.                                                       |
| `@ally/analyzer-ai`       | AI-assisted WCAG task discovery, prompt safety, result validation, and provider boundary. |
| `@ally/markup-validator`  | Optional Nu HTML Checker integration, separate from accessibility findings and score.     |
| `@ally/remediation`       | Deterministic, framework-agnostic remediation catalog for deduplicated findings.          |
| `@ally/reporter-json`     | Writes `audit.json` plus per-engine raw output.                                           |
| `@ally/cli`               | `ally <url>` and `ally serve` — parsing, orchestration, summary.                          |
| `@ally/fixtures`          | Local benchmark pages with known problems, and a server for them.                         |
| `@ally/config`            | Shared TypeScript configuration.                                                          |
| `@ally/report`            | Static Astro report. Consumes the model; never runs audits.                               |
| `@ally/net-guard`         | SSRF protection: URL validation and DNS-aware egress proxy.                               |
| `@ally/runner-core`       | Environment-agnostic hosted-job execution, used by the standalone runner and local dev.   |

The hosted apps follow the same rule: `apps/web` and `apps/worker` are the
Cloudflare control plane, `apps/runner` is the standalone Node execution
plane, and none of them contain accessibility logic of their own — see
[Hosted (Level 2)](#hosted-level-2).

Two naming rules carry meaning:

- **`engine-*` is a third-party engine**, wrapped in an adapter. Every concrete
  third-party type stays inside its adapter package.
- **`analyzer-*` is Ally's own**, and _drives_ the browser rather than
  inspecting a snapshot. The report keeps them apart, because they answer
  different questions and fail in different ways.

And two structural rules keep it honest:

- **`@ally/core` knows no concrete engine.** It imports nothing from axe, IBM,
  Alfa, QualWeb, Playwright, tabbable or Astro. Engines implement `AuditEngine`
  and are passed in.
- **Normalizers are pure.** `run()` touches the browser; `normalize()` is a pure
  function over serializable output, so every normalizer is unit-tested against
  recorded engine responses with no browser at all.

### Canonical element paths

Deduplication has to answer "did two engines find this on the same element?",
and every engine answers "where?" differently — axe returns a CSS selector,
QualWeb an `:nth-child` chain, IBM an XPath, Alfa a path into its own DOM copy.

Ally normalizes all of them onto one form:

```text
/html[1]/body[1]/main[1]/p[2]
```

Adapters that report selectors resolve them in the page, through one shared
helper in `@ally/browser`, so every adapter computes the identical path. Alfa's
paths address text nodes, so the trailing `text()[n]` step is dropped — which is
what lets Alfa's finding about the text inside a paragraph line up with axe's
finding about the paragraph.

## Deduplication

Two findings are merged only when they share a rule family, resolve to the same
element, make compatible claims about WCAG, and classify the rule the same way.

| Confidence | Meaning                                         |
| ---------- | ----------------------------------------------- |
| `exact`    | The engines cited exactly the same criteria.    |
| `probable` | Their criteria overlap but are not identical.   |
| `none`     | Nothing merged — a single engine reported this. |

Findings with no element path are never merged. Findings whose criteria are
disjoint are never merged. A WCAG finding is never merged with a best-practice
one. **A false merge hides a real problem; a missed merge only costs a duplicate
row**, so Ally errs towards leaving findings apart.

Every merged finding keeps each source's own rule id, severity and message as
evidence, and reports how many engines agreed.

## Automated Accessibility Score

Deterministic, documented, versioned and reproducible — and rendered in the
report alongside the arithmetic that produced it.

```text
weight  = severity weight × classification multiplier
group   = one rule family + one criterion set
cost    = weight × (1 + ln(findings in group))
score   = round(100 × 40 / (40 + Σ cost))
```

| Severity   | Weight |     | Classification | Multiplier |
| ---------- | -----: | --- | -------------- | ---------: |
| `critical` |     10 |     | WCAG           |         ×1 |
| `serious`  |      6 |     | Unclassified   |       ×0.7 |
| `moderate` |      3 |     | Best practice  |       ×0.4 |
| `minor`    |      1 |     |                |            |
| `info`     |      0 |     |                |            |

The design constraints matter more than the constants:

- **100 does not mean WCAG conformant.** It means no engine reported a problem.
- **Duplicates are charged once**, because scoring runs on deduplicated findings.
- **Adding an engine cannot lower the score on its own** — only genuinely new
  problems cost anything.
- **A recurring problem is charged once**, with logarithmic growth: sixty
  low-contrast paragraphs are one problem repeated, not sixty problems.
- **Engine failures reduce coverage, not the score.** The report says which
  engine is missing, next to the number.
- **Only failures are scored.** Questions an engine leaves to a person
  (HTML_CodeSniffer's `warning` and `notice`) go to a separate “Manual review”
  list, and findings that only cite AAA criteria go to “Level AAA only”.
- **Two scores compare only with the same version and the same engines.** The
  current version is 2; lists mark a score from an older version or with an
  engine missing as not comparable.

## Keyboard analysis

`@ally/analyzer-keyboard` is Ally's first analyzer that is not a static engine.
It determines the expected sequential focus order with
[`tabbable`](https://github.com/focus-trap/tabbable), then presses Tab and
Shift+Tab in Chromium and records where focus actually lands.

It reports positive `tabindex` values, tabbable elements the traversal never
reached, stops nothing predicted, focus landing on `<body>`, and repeating focus
cycles — classified as a **potential** keyboard trap, because a modal dialog may
cycle focus on purpose.

Every traversal is bounded: a Tab-press budget, a Shift+Tab budget, a timeout
and repeated-state detection. A traversal that ended early says so rather than
presenting a truncated sequence as complete.

It only navigates. It does not click, and does not press Enter, Space or Escape.

## Commands

| Command              | What it does                                         |
| -------------------- | ---------------------------------------------------- |
| `pnpm ally <url>`    | Audit a page and build its report                    |
| `pnpm ally serve`    | Run audits from a local page in your browser         |
| `pnpm dev`           | Astro report in watch mode                           |
| `pnpm build`         | Build every package and the report, in order         |
| `pnpm test`          | Unit tests (Vitest)                                  |
| `pnpm test:e2e`      | Playwright tests of the report and the web app       |
| `pnpm sample:create` | Audit the sample page again for `/sample`            |
| `pnpm typecheck`     | Type-check every package independently               |
| `pnpm lint`          | ESLint, type-aware, including `.astro`               |
| `pnpm format`        | Prettier                                             |
| `pnpm check`         | The full local quality gate                          |
| `pnpm wcag:sync`     | Dev-time W3C source freshness check and dataset diff |
| `pnpm ai:smoke`      | Deterministic Worker AI provider smoke tests         |

### WCAG dataset freshness

Normal audits make `0` network requests to W3C. The WCAG source of truth is
the official W3C WCAG 2.2 Recommendation, while Ally stores a concise local
WCAG 2.2 A/AA dataset and records its dataset revision in each report. Run
`pnpm wcag:sync` during development to fetch W3C, validate the expected
55-criterion A/AA matrix, and expose deterministic diffs for review. A
scheduled GitHub Action runs the same check monthly; it does not deploy new
interpretations automatically.

## Testing

Vitest covers everything that is a pure function over data: severity and WCAG
normalization, canonical paths, every engine normalizer, deduplication, scoring,
keyboard sequence analysis and cycle detection, CLI parsing and the reporter.
Engine normalizers run against **real captured engine responses** in
`packages/engine-*/src/__fixtures__`, recorded by
`node scripts/capture-fixtures.ts`. No unit test launches a browser.

Playwright covers the built report. `scripts/prepare-e2e.ts` runs the real
pipeline against local fixture pages and produces two artifacts — one healthy,
one where an engine deliberately failed and the page traps focus — then builds
both reports. The tests assert the page against the artifact it was built from,
so they test the report rather than the engines.

Ally also audits its own report with its own axe adapter, and fails if the
report has any moderate-or-worse violation. That check has already caught one
real bug.

The web app gets the same treatment: `apps/web/e2e` opens every screen in
Chromium, Firefox and WebKit against a mocked API, then audits each one with all
the engines, in light and dark, at 390 and 1,280 pixels. Any A or AA failure
breaks the build.

### Benchmark fixtures

`packages/fixtures/pages` holds small local pages with known problems, served
over HTTP on an ephemeral port:

```text
accessible.html      a control — should produce few or no findings
missing-label.html   images, buttons and controls with no accessible name
contrast.html        text and a button below the contrast thresholds
tabindex.html        positive tabindex values and an off-screen control
keyboard-cycle.html  focus cycled between three controls, unable to leave
```

Public websites change without warning; these do not. When a fixture audit
changes, Ally changed.

## What is not built yet

Deliberately absent, in rough order of intent: activation behaviour (Enter,
Space, Escape), modal and widget interaction, focus restoration,
accessibility-tree inspection, custom rules, multi-page crawling, and
authenticated audits.

The hosted control plane — `apps/web` and `apps/worker`, see
[Hosted (Level 2)](#hosted-level-2) — is deployed to Cloudflare. The
standalone execution runner (`apps/runner`) still needs a Docker host to
actually process queued audits; until one is running, submitted jobs stay
`queued` (see `docs/software-design-document.md` §14 for the exact
remaining gaps). Deliberately still absent regardless: CI-triggered audits,
schedules, teams, and billing.

## Licensing

Ally is licensed under the [Apache License 2.0](LICENSE).

The accessibility engines Ally orchestrates are **separate projects under their
own licenses** — MPL-2.0, Apache-2.0, MIT and ISC respectively. Ally consumes
them as dependencies and does not vendor or relicense their source. See
[NOTICE](NOTICE) for what is used and why.
