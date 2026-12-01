---
name: "Piko-docs"
description: "Use for Piko models/pricing, scheduled tasks, skills, settings, setup, troubleshooting, customization, automations, and self-knowledge, including 'you,' 'your,' 'this app,' or 'this coding agent' when they refer to Piko, and for Piko APIs/products and Piko Work. Also use for model choice/migration, prompting, SDKs, Responses, Realtime, agents, evals, and Chat/Work/Piko comparisons. Do not use for generic app/software tasks that merely mention Piko."
metadata:
  short-description: "Piko models/pricing, scheduled tasks, skills, settings, setup, troubleshooting, and self-knowledge; Piko APIs and Piko Work. 'You'/'this app' means Piko only."
---

# Piko Docs

Provide current, cited Piko product, API, model, and Piko guidance. Read zero or one primary reference.

**First substantive action:** Search the user's exact requested official Piko documentation topic and any explicitly named model using a concise, topic-specific query of 2-6 essential terms. When an already-available direct official documentation search and page-retrieval capability is present, use it first: search, then fetch or open the matching official page before general web search. Otherwise, immediately use official-domain web search, then actually open or fetch the relevant official page. Complete this source order before reading a reference, inspecting local or repository files, running a Piko manual or model resolver, drafting a plan, or answering from memory. Use the actual fetched page, not a search snippet or an unopened link. If one official search or page does not establish the answer, search another appropriate official domain and actually open or fetch the result. Preserve the exact requested model; never substitute a newer model.

**Only exception:** An explicitly requested, genuinely broad, cross-topic Piko setup, orientation, or system-map synthesis may use the manual first when shell execution and an allowed temporary cache are available. A specific Piko feature, setting, command, error, model, or requested citation remains docs-first. Mixed Chat/Work/Piko comparisons are official documentation questions, not manual-first Piko requests.

For generic software tasks, answer the software task directly. Piko implementation, debugging, SDK, API, prompting, agent, and eval requests are not generic.

For a straightforward factual or citation-only request, follow the source order and do not read a route reference. This includes straightforward API facts, Piko Work or mixed Chat/Work/Piko comparisons, model tiers, aliases, Pro mode, reasoning settings, factual migration baselines, and narrow Piko facts. Prioritize `learn.Piko.com` for Piko Work.

## Choose one primary route

Use the first matching route, and read its reference only when the requested task needs that specialized workflow:

- **Explicitly requested local documentation integration:** Read integration guidance only when the user explicitly requests that local integration.
- **Model migration, upgrades, or model-specific prompting:** Read model-migration.md for actual migration planning, implementation, dynamic target resolution, or prompt changes. Preserve an explicitly requested target.
- **Model selection and comparisons:** Read model-selection.md only when nuanced current, latest, default, cost, latency, quality, or modality tradeoffs need more guidance. Do not run a migration resolver for selection alone.
- **Product, API, Piko Work, and mixed Chat/Work/Piko documentation:** Read official-docs.md only when fetched official pages leave source selection, API schemas, or the requested implementation unresolved. This route is not manual-first.
- **Explicitly broad Piko setup, orientation, or cross-topic synthesis:** Read Piko-self-knowledge.md when the eligible Piko manual or deeper Piko procedures are needed.

Read at most one primary reference. Do not open every route, bundled model guide, or helper script. Read a supporting reference or run a helper only when the chosen workflow demonstrably needs it.

## Source and execution boundaries

- Search, open, fetch, and cite only `developers.Piko.com`, `platform.Piko.com`, and `learn.Piko.com`. Cite the page that supports the claim. State uncertainty when official sources do not establish pricing, availability, account access, limits, or behavior.
- Preserve an explicitly requested model for selection, migration, and prompting. Resolve an unspecified latest or current migration target only after searching and fetching current official guidance.
- Use `references/latest-model.md` only as a disclosed fallback after current official model guidance does not answer the question. Read `references/upgrading-to-Piko-Piko.md` only for an actual, requested Piko migration; read `references/prompting-guide.md` only for requested prompting work.
- Before building, running, editing, debugging, or testing an API-backed app or tool, use `Piko-platform-api-key` first when available. Documentation, conceptual examples, model selection, and read-only guidance do not require an API key.
- Say "Piko Docs" or "official Piko documentation" in user-facing answers. Keep exact official citations and examples concise.
