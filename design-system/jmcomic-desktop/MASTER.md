# JMComic Desk — Design System Master

> Source of truth for the desktop UI. When a page-specific override exists under `pages/`, it overrides this file.

**Project:** JMComic Desk（漫画下载台）
**Direction:** Paper & Vermilion（纸页与朱砂）— editorial, calm, flat, content-first
**Design dials:** Variance 3/10 · Motion 3/10 · Density 6/10
**Theme:** Light + dark, token-driven, follows system by default

---

## 1. Visual Direction

- **Mood:** a quiet reading desk: warm paper, ink typography, one vermilion accent, crisp rules instead of heavy shadows.
- **Layout:** left sidebar (navigation + engine status) + editorial main column. Generous margins, clear section rhythm, no nested cards inside cards unless necessary.
- **Motion:** subtle 150–220 ms state transitions, progress bar width easing, small fade-in for preview. Respect `prefers-reduced-motion`.
- **Anti-patterns:** no gradients as decoration, no glassmorphism, no neon, no emoji icons, no oversized marketing hero, no layout-shifting hover transforms.

---

## 2. Three-Layer Tokens

Implementation lives in `src/styles/tokens.css`.

### Layer 1 — Primitives

Warm neutral ramp, terracotta accent ramp, and functional colors:

| Token | Light | Dark | Purpose |
|---|---|---|---|
| `--paper-50` | `#FCF9F3` | `#1C1916` | raised surface |
| `--paper-100` | `#F5F1E8` | `#141210` | app background |
| `--paper-200` | `#ECE5D8` | `#26221E` | muted surface |
| `--ink-900` | `#1E1B18` | `#F3EDE2` | primary text |
| `--ink-600` | `#6A6157` | `#A89D8D` | secondary text |
| `--line-200` | `#DCD3C4` | `#342E27` | dividers |
| `--line-500` | `#94856E` | `#7A6B58` | input/control borders (≥3:1) |
| `--vermilion-600` | `#B4472C` | `#E28A6C` | primary action |
| `--vermilion-700` | `#973820` | `#EFA184` | hover |
| `--on-vermilion` | `#FFF9F2` | `#21120D` | text on primary |

Functional colors (text on matching surface):

| Role | Light text / surface | Dark text / surface |
|---|---|---|
| success | `#3D6A4E` / `#E3EEE5` | `#8EB99A` / `#1D2A21` |
| warning | `#8A5D18` / `#F6EAD3` | `#D8A65B` / `#2D2518` |
| danger | `#B23A3A` / `#F5DFDD` | `#E58B8B` / `#2E1D1D` |
| info | `#3D5F7B` / `#E2ECF3` | `#93B7D3` / `#1B2730` |

All body text pairs are ≥4.5:1; control borders use `--line-500` (≥3:1).

### Layer 2 — Semantic

`--color-bg`, `--color-surface`, `--color-surface-muted`, `--color-fg`, `--color-fg-muted`,
`--color-border`, `--color-border-strong`, `--color-primary`, `--color-primary-hover`,
`--color-on-primary`, `--color-accent-soft`, `--color-success`, `--color-success-surface`,
`--color-warning`, `--color-warning-surface`, `--color-danger`, `--color-danger-surface`,
`--color-info`, `--color-info-surface`, `--color-ring`.

### Layer 3 — Component

`--button-*`, `--input-*`, `--card-*`, `--badge-*`, `--progress-*`, `--sidebar-*`, `--focus-ring`.
Components must only consume semantic/component tokens, never raw hex values.

---

## 3. Typography

- **Display / brand / large numerals:** `Newsreader Variable`, `Noto Serif SC`, `Songti SC`, serif.
- **UI / body:** `Inter Variable`, `Segoe UI`, `Microsoft YaHei UI`, `PingFang SC`, sans-serif.
- **Logs / technical:** `Cascadia Code`, `JetBrains Mono`, `Consolas`, monospace.
- **Scale:** 12 / 13 / 14 / 16 / 18 / 22 / 28 / 36 px. Body 14–15px, line-height 1.6.
- **Weights:** 400 regular, 500 medium, 600 semibold for compact emphasis only. No 700+ display weights.
- **Labels:** 12–13px, medium; never use letter-spaced uppercase as the only hierarchy cue.

---

## 4. Spacing, Radius, Elevation

- **Spacing:** 4, 8, 12, 16, 20, 24, 32, 40, 48 px. 4/8 rhythm.
- **Radius:** `--radius-sm: 6px`, `--radius-md: 10px`, `--radius-lg: 14px`, `--radius-xl: 20px`.
- **Elevation:** flat by default; `--shadow-card: 0 1px 2px rgba(30,27,24,.05)`; popover `0 12px 32px rgba(30,27,24,.14)`. No large decorative shadows.

---

## 5. Component Specs

### Button

| Variant | Background | Text | Border | Use |
|---|---|---|---|---|
| primary | `--color-primary` | `--color-on-primary` | none | one main action per view |
| secondary | `--color-surface` | `--color-fg` | 1px `--color-border-strong` | secondary actions |
| ghost | transparent | `--color-fg` | none | subtle/inline actions |
| danger | transparent | `--color-danger` | 1px `--color-danger` | cancel/remove |

Heights: 32 (sm), 40 (md), 48 (lg). Icon 16/18/20px. Hover 150ms, active no layout shift, focus-visible 2px ring + 2px offset, disabled 0.45 opacity + `not-allowed`.

### Input / Select

- Height 44px, radius `--radius-md`, background `--color-surface`, border 1px `--color-border-strong`.
- Focus: border `--color-primary`, 3px soft ring. Error: border `--color-danger`, inline message below.
- Always show a visible label; placeholder is an example, not a label.

### Card

- Background `--color-surface`, 1px `--color-border`, radius `--radius-lg`, padding 20–24px.
- No nested shadowed cards. Use dividers and section headers for hierarchy.

### Badge

- Pill radius, 12px text, 4px 10px padding. Status badges use functional surface + text pairs, and always include a label (color is never the only cue).

### Progress

- Track `--color-surface-muted`, fill `--color-primary`, height 8px (large) / 6px (inline), radius full.
- `role="progressbar"` with `aria-valuenow/min/max`; indeterminate state uses a subtle pulse, reduced-motion aware.

### Dialog

- Scrim `rgba(20,18,16,.55)`, panel max-width 520px, radius `--radius-xl`, padding 28px, focus trap, Esc closes, focus returns to trigger.

---

## 6. Page Structure

- **Sidebar (224px):** brand mark, nav (下载台 / 任务队列 / 设置 / 运行日志), engine status footer, theme switch.
- **Top bar:** page title + one-line description, right-side engine pill.
- **Download desk:** source input card → album preview + chapter picker + options → active download strip.
- **Queue:** task list with status, progress, actions; empty state with CTA.
- **Settings:** grouped sections; explicit save bar with dirty indicator.
- **Logs:** monospace log viewer, refresh/clear/copy, auto-scroll.

---

## 7. UX Rules

1. Every clickable element uses `cursor: pointer`; icon-only buttons have `aria-label` and tooltips.
2. Form fields have labels, hints, and errors near the field; Enter submits the source input.
3. Loading states use skeletons or button spinners; never leave a dead click.
4. Errors explain what happened and the next step; keep technical detail collapsible/secondary.
5. Keyboard: visible focus rings, logical tab order, modal focus trap, Esc to close.
6. Use one icon family (Phosphor, regular weight) with consistent sizing (16/18/20).
7. First launch shows the adult/legal notice before any network request.
8. Never show raw engine stack traces as the primary message; put them in logs.

---

## 8. Pre-Delivery Checklist

- [ ] No emoji used as icons; icons are SVG from Phosphor.
- [ ] Text contrast ≥4.5:1 in both themes; control borders ≥3:1.
- [ ] Focus-visible states on all interactive controls.
- [ ] `prefers-reduced-motion` respected.
- [ ] All buttons have hover/active/disabled/loading states.
- [ ] No hardcoded colors in components; tokens only.
- [ ] Layout checked at 1024×720 and 1440×900; no horizontal scroll at min window size.
- [ ] Dialog traps focus and closes on Esc.
- [ ] Progress has accessible semantics and text fallback.
