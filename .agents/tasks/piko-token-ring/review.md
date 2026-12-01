# Review: Token Usage Ring Indicator

## Evidence summary

### 1. SVG ring and popup HTML — ✅

`index.html` line 475–481: `#ai-token-btn` is present with class `ai-token-btn ai-action-btn`, starts `hidden`. Inside it: `<svg … viewBox="0 0 20 20">` with two `<circle>` elements (`ai-token-ring-track` and `ai-token-ring-fill`), and `<span id="ai-token-label">`. The ring geometry is consistent: `r="8"`, `transform="rotate(-90 10 10)"` for the 12 o'clock start, viewBox `0 0 20` with stroke-width 2 filling it exactly. TypeScript grabs the circle as `SVGCircleElement` via `el<SVGCircleElement>("ai-token-ring-fill")` — correct.

### 2. `aiSessionMeta` populated after each AI response — ✅

`main.ts` line ~6858: inside `submitAi → ask()`, on the Tauri branch, `aiSessionMeta` is assigned immediately after a successful `invoke("ask_ai", …)` call, before `updateAiFooter()` which then calls `updateAiTokenRing()`. All six fields (`provider`, `model`, `contextWindow`, `totalTokens`, `inputTokens`, `outputTokens`, `messages`) are populated. Demo mode never sets `aiSessionMeta`, so the button stays hidden — correct for a non-API path.

### 3. Ring hidden with no data, shown with data — ✅

`updateAiTokenRing()` (line ~5267): guards with `if (!aiSessionMeta) { aiTokenBtn.hidden = true; return; }` then `aiTokenBtn.hidden = false` before computing stroke values.

### 4. Outside-click closes the popup — ✅

`document.addEventListener("click", …)` (line ~7464): closes popup and removes `is-on` class whenever `aiTokenPopupOpen` is true. The button's own click handler calls `e.stopPropagation()` to prevent the document handler from immediately re-closing.

### 5. CSS styles — ✅ for button/ring; ❌ for popup positioning

`styles.css` lines 8048–8160: `.ai-token-btn`, `.ai-token-ring`, `.ai-token-ring-track`, `.ai-token-ring-fill`, `.ai-token-label`, `.ai-token-btn.is-on` variants, `.ai-token-popup`, `.ai-token-popup-grid`, `.ai-token-stat`, `.ai-token-stat-label`, `.ai-token-stat-value` — all present and plausible.

**Popup positioning bug (blocker):** `.ai-token-popup` is styled `position: absolute; bottom: calc(100% + 8px); right: 0;`. Its containing block is `.ai-card` (`position: relative`). `bottom: calc(100% + 8px)` places the popup's bottom edge 8 px above the *top* of `ai-card`, not above the footer. The `.notch` has `contain: paint` (confirmed in styles.css), which clips all painted descendants. The popup will be clipped out of view entirely — the user will never see it after clicking the ring button. See details in finding F-1 below.

### 6. Build passes with zero errors — ✅ (per task description; not re-run)

---

## Findings

### F-1 — Popup invisible: wrong containing block for `bottom: calc(100% + 8px)`

**File/lines:** `index.html` line 468 (popup placement); `styles.css` line 8098–8099 (`.ai-token-popup` position rules); `styles.css` lines 6841–6849 (`.ai-card` has `position: relative`, no `overflow: hidden`); `styles.css` notch `.notch { contain: paint }`.

**Trigger path:** Any user click on `#ai-token-btn` after at least one AI response. `renderAiTokenPopup()` populates it; `aiTokenPopup.hidden = false` is set. The popup is a direct child of `#ai-card` (sibling of `#ai-card-footer`). `#ai-card` is `position: relative` and fills the whole ai-surface panel. `bottom: calc(100% + 8px)` on the popup means: popup bottom = (top of ai-card) − 8 px, placing the entire popup above ai-card's top edge. The `.notch` applies `contain: paint`, which establishes a paint containment context clipping everything outside the notch boundary. At the moment of display the popup lies entirely above ai-card's top, well outside the notch, and is clipped invisible.

**User-visible consequence:** Clicking the token ring button never produces a visible popup; the user sees only the `is-on` state of the ring (stroke turns blue) with no stats panel.

**Correction:** Move `#ai-token-popup` inside `#ai-card-footer` or `#ai-actions`, and add `position: relative` to whichever element becomes its containing block. Then `bottom: calc(100% + 8px)` will correctly place the popup 8 px above the footer row. Alternatively, keep the current DOM position but change the `bottom` value to account for the footer height from the card bottom (the footer is `min-height: 28px` + `padding-top: 6px` + card `padding-bottom: 12px` ≈ 46 px), changing to `bottom: 46px` — though moving the DOM node is cleaner and future-proof.
