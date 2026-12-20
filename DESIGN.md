# NoobChart Design System (`DESIGN.md`)

**Direction:** Japanese Precision (`Ma` · `Kanso` · `Shibui`) × Modern Financial Terminal

## 1. Color Tokens

### Dark Mode (Default — Sumi Obsidian)
- **Canvas Background (`--bg-main`, `--background`)**: `#08090B`
- **Elevated / Rail (`--bg-secondary`)**: `#101216`
- **Surface Card (`--bg-surface`, `--card`)**: `#16181D`
- **Hover / Raised (`--bg-elevated`)**: `#1D2027`
- **Hairline Border (`--border`)**: `#252830` (`rgba(245, 244, 240, 0.08)` subtle rules)
- **Primary Text (`--text-primary`, `--foreground`)**: `#F5F4F0` (Paper White)
- **Secondary Text (`--text-secondary`)**: `#9B9EA6`
- **Muted Label (`--text-muted`)**: `#6C7079`

### Light Mode (Warm Washi Paper)
- **Canvas Background (`--bg-main`, `--background`)**: `#F5F4F0`
- **Surface Card (`--bg-surface`, `--card`)**: `#FFFFFF`
- **Elevated (`--bg-elevated`)**: `#EBE9E3`
- **Hairline Border (`--border`)**: `#DDD9D0`
- **Primary Text (`--text-primary`, `--foreground`)**: `#111216`
- **Secondary Text (`--text-secondary`)**: `#5A5D66`
- **Muted Label (`--text-muted`)**: `#7B7F88`

### Semantic & Brand Accents
- **Samurai Crimson (`--accent`, `--primary`)**: `#C91D37` (hover `#DF2743`). Strictly reserved for primary CTAs, brand highlights, and focus rings. Never paired with decorative purple gradients.
- **Bullish Emerald (`--bull`)**: `#26A69A` (Dark) / `#16897E` (Light)
- **Bearish Coral (`--bear`)**: `#EF5350` (Dark) / `#D63B38` (Light)

## 2. Typography
- **Display & UI Sans**: `Inter`, system sans fallback (`font-feature-settings: "cv02", "cv03", "cv04", "cv11"`).
  - Hero Headline: `clamp(2.35rem, 4.3vw, 3.75rem)`, weight `700`, line-height `1.04`, tracking `-0.036em`.
  - Section Headings: `clamp(1.75rem, 2.8vw, 2.45rem)`, weight `700`, line-height `1.12`, tracking `-0.03em`.
  - Body Copy: `15px–16px`, line-height `1.6`, max measure `58ch`.
- **Tabular Numerals (`--font-mono`)**: `IBM Plex Mono` strictly for market prices, OHLCV readouts, percentage changes, Pine code snippets, and keyboard shortcuts (`font-variant-numeric: tabular-nums`). Avoid uppercase decorative mono eyebrows.
- **Japanese Accent (`--font-jp`)**: `Noto Sans JP` used sparingly for authentic conceptual anchors (`間`, `簡素`, `渋い`, `精度`).

## 3. Spacing, Layout & Surface Rules
- Centered container `max-width: 1240px`, symmetric horizontal padding (`28px` desktop, `20px` tablet, `16px` mobile).
- Consistent section vertical spacing `clamp(72px, 8.5vw, 116px)` declared independently from container horizontal padding so padding never collapses.
- Controlled corner radii (`6px` small controls, `10px` cards, `14px` showcase window).
- Hero fits cleanly inside a `1280×800` / `1440×900` first viewport without pushing primary actions below the fold.
- Zero ambient particles, zero glowing blur orbs, zero `01/02/03` decorative counters, zero em dashes in visible UI copy.

## 4. Motion Tokens & Budgets
- **Easing**: `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)`. Never use `ease-in` on interactive UI.
- **Budgets**:
  - Button press / hover feedback: `120–160ms` (`:active { transform: scale(0.97) }`, hover gated via `@media (hover: hover) and (pointer: fine)`).
  - Dropdowns & menus: `150–200ms` anchored to trigger (`transform-origin`).
  - Feature tabs & content transitions: `200–280ms` (`opacity` + `translateY(6px)`).
  - Section reveals: `<= 460ms` compositor-only (`transform`, `opacity`), disabled under `prefers-reduced-motion: reduce`.
  - Zero infinite background animations on resting sections. Zero animations on `⌘K` Command Palette open/close.
