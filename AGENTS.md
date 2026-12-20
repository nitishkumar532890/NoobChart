# NoobChart Engineering Guidelines (AGENTS.md)

## UI Architecture & Component Standards

1. **Use installed UI libraries and design skills before building custom components.**
   - Always check installed Emil Kowalski design skills (`pick-ui-library`, `emil-design-eng`, `animate`, `review-animations`, `improve-animations`, `animation-performance`, `remove-animations`, `gestures`, `apple-design`, `mobile-native`, `break-ui`) and 21st.dev skills before authoring UI.
   - Standard primitives: `@base-ui/react` (advanced accessible menus, drawers, selectors, popovers) and `radix-ui` (dialogs, tooltips, context menus, overlays).
   - Command palette (`⌘K` / `Ctrl+K`): `cmdk`.
   - Global notifications / toasts: single `<Toaster />` from `sonner` (never toast per live market tick).
   - Mobile drawers / bottom sheets: `vaul` or maintained `@base-ui/react/drawer`.
   - Live tabular numeric transitions: `@number-flow/react` (with `tabular-nums`, throttled, never on every candlestick/tick).
   - Motion & micro-interactions: `motion` (`motion/react`) for springs/gestures, CSS transitions (`transform`, `opacity`, `--ease-out`) for standard UI, CSS/marketing components (`@magicui/*`, `@aceternity/*`, `@shitui/*`) restricted to homepage/non-chart chrome.
2. **Prefer maintained, accessible, and lightweight components.**
   - Zero animation on keyboard-initiated actions (`⌘K`, shortcuts) or 100+/day controls.
   - Respect `prefers-reduced-motion`, `@media (hover: hover) and (pointer: fine)`, `transform-origin`, and GPU-only (`transform`, `opacity`) transitions under 300ms.
   - Never inject heavy WebGL, shaders, particle loops, or decorative motion inside the chart canvas / trading terminal.
3. **Reuse existing UI components.**
   - Import shared UI from `src/components/ui/*` and utilities from `src/lib/utils.ts`.
4. **Maintain a single unified design system.**
   - Align colors, typography, radii, and spacing with `design-tokens.css` and `src/styles/shadcn.css` (Japanese-inspired obsidian dark `#09090B` / warm ivory `#F7F5F0` + crimson `#C91D37` brand accent + emerald `#26A69A` / coral `#EF5350` market tokens).
5. **Use official registries and MCP tools.**
   - Use configured `@shadcn`, `@shitui`, `@magicui`, and `@aceternity` registries in `components.json` and configured `shadcn` / `21st-dev` MCP servers.
6. **Avoid duplicate dependencies and never install unnecessary libraries.**
   - Check `package.json` before adding packages; keep zero duplicate primitives/utils.
7. **Never use paid resources without permission.**
   - Use free/open-source tiers and free components only.
8. **Prioritize functionality, performance, and design quality over decoration.**
   - Preserve 60 FPS chart zooming, panning, and scrolling; do not modify `chart/scroll-physics.js` (protected by SHA-256 lock in `build.mjs`), market data APIs, database schemas, or auth backend unless explicitly asked.
