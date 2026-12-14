# Design

Pointer doc. The spec is `client/DESIGN.md` (Task Flow's own design system, Inter font). The live tokens are in `client/tailwind.config.js`.

## Facts (Chunk 0)
- `client/DESIGN.md` was replaced on 2026-12-14 with an original spec built from the real Tailwind tokens (monochrome ink `#111111`, status colours only). The previous third-party-derived spec was removed.
- `tailwind.config.js` font stacks still name `SF Pro Display` / `SF Pro Text`; they switch to Inter in Chunk 13 (`E1.18`). `client/index.html` already loads Inter from Google Fonts (third party, `D7`; self-hosting is decided in Chunk 26).
- `danger` `#ef4444` and `success` `#22c55e` fail AA contrast as small text on white; darker text tokens come in Chunk 36 (`D8`).

## Rules going forward
- Use existing components in `client/src/components/` before adding new ones.
- New workflow screens (builder, executions, integrations, approvals) follow `client/DESIGN.md` and reuse `Sidebar` and `AppLayout`.
- Do not copy any brand's look, fonts or assets.
- Every screen handles its states (Section L), loaders (Section F) and `prefers-reduced-motion`.
- Accessibility: contrast ≥ 4.5:1, visible focus, labelled inputs (`D8`, `D9`).
