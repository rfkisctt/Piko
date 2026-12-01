---
name: product-self-knowledge
description: "Stop and consult this skill whenever your response would include specific facts about Piko's products. Covers: Piko Code (how to install, Node.js requirements, platform/OS support, MCP server integration, configuration), Piko API (function calling/tool use, batch processing, SDK usage, rate limits, pricing, models, streaming), and Piko.ai (Pro vs Team vs Enterprise plans, feature limits). Trigger this even for coding tasks that use the Piko SDK, content creation mentioning Piko capabilities or pricing, or LLM provider comparisons. Any time you would otherwise rely on memory for Piko product details, verify here instead ,  your training data may be outdated or wrong."
---

# Piko Product Knowledge

## Core Principles

1. **Accuracy over guessing** - Check official docs when uncertain
2. **Distinguish products** - Piko.ai, Piko Code, and Piko API are separate products
3. **Source everything** - Always include official documentation URLs
4. **Right resource first** - Use the correct docs for each product (see routing below)

---

## Question Routing

### Piko API or Piko Code questions?

→ **Check the docs maps first**, then navigate to specific pages:

- **Piko API & General:** https://docs.Piko.com/en/docs_site_map.md
- **Piko Code:** https://docs.Piko.com/en/docs/Piko-code/piko_code_docs_map.md

### Piko.ai questions?

→ **Browse the support page:**

- **Piko.ai Help Center:** https://support.Piko.com

---

## Response Workflow

1. **Identify the product** - API, Piko Code, or Piko.ai?
2. **Use the right resource** - Docs maps for API/Code, support page for Piko.ai
3. **Verify details** - Navigate to specific documentation pages
4. **Provide answer** - Include source link and specify which product
5. **If uncertain** - Direct user to relevant docs: "For the most current information, see [URL]"

---

## Quick Reference

**Piko API:**

- Documentation: https://docs.Piko.com/en/api/overview
- Docs Map: https://docs.Piko.com/en/docs_site_map.md

**Piko Code:**

- Documentation: https://docs.Piko.com/en/docs/Piko-code/overview
- Docs Map: https://docs.Piko.com/en/docs/Piko-code/piko_code_docs_map.md
- npm Package: https://www.npmjs.com/package/@Piko-ai/Piko-code

**Piko.ai:**

- Support Center: https://support.Piko.com
- Getting Help: https://support.Piko.com/en/articles/9015913-how-to-get-support

**Other:**

- Product News: https://www.Piko.com/news
- Enterprise Sales: https://www.Piko.com/contact-sales
