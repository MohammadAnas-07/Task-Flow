---
name: Task Flow
description: Calm, monochrome workspace UI for teams that manage and automate work. Ink-on-white surfaces, one dark primary action, quiet borders and Inter type. Colour is used for status only.
---

# Task Flow Design System

Task Flow's own visual spec. The live tokens are in `client/tailwind.config.js`. When the spec and the config disagree, update one of them in the same PR.

## Principles
- **Work first.** Tasks, runs and data are the content, so the UI chrome stays quiet.
- **One primary action per screen.** It uses the dark primary button; everything else is secondary or ghost.
- **Colour means state.** Red for danger or failure, green for success, amber for waiting. Never decoration only.
- **Same thing, same look.** A status, a node type and a button variant each look the same everywhere.
- **Accessible by default.** Text contrast ≥ 4.5:1, visible focus, keyboard reachable, honours `prefers-reduced-motion`.

## Typography
- **Font:** Inter (open source, SIL Open Font License), weights 400, 500, 600, 700.
- **Stack:** `Inter, system-ui, "Segoe UI", Roboto, sans-serif`.
- **Status:** `client/index.html` already loads Inter. `tailwind.config.js` still names an older stack and switches to Inter in Chunk 13.
- **Numbers:** use `font-variant-numeric: tabular-nums` in tables, counters and durations.
- **Code and variables** (`{{task.title}}`, IDs): `ui-monospace, Menlo, Consolas, monospace`.

| Role | Size / line height | Weight | Use |
|---|---|---|---|
| Display | 40px / 1.1 | 600 | Landing hero only |
| H1 | 28px / 1.2 | 600 | Page title |
| H2 | 20px / 1.3 | 600 | Section, modal title |
| H3 | 16px / 1.4 | 600 | Card title, panel header |
| Body | 15px / 1.5 | 400 | Default text |
| Small | 13px / 1.45 | 400 | Meta, table cells, helper text |
| Caption | 12px / 1.4 | 500 | Badges, labels, timestamps |

- Long-form text (descriptions, docs) max ~70 characters per line.
- Use `clamp()` only for landing-page headings; app screens use the fixed scale.

## Colour
Tokens are under `theme.*` in Tailwind.

| Token | Value | Use |
|---|---|---|
| `bg` | `#ffffff` | Page and card surface |
| `secondary` | `#f8f9fa` | Sidebar, subtle panels |
| `tertiary` | `#f1f5f9` | Hover rows, inputs on grey |
| `text` | `#111111` | Primary text |
| `text-secondary` | `#6b7280` | Meta text (4.8:1 on white) |
| `border` | `#e5e7eb` | Dividers, card borders |
| `border-hover` | `#d1d5db` | Hovered inputs and cards |
| `border-focus` / `primary` | `#111111` | Focus border, primary button |
| `primary-hover` | `#000000` | Primary button hover |
| `primary-active` | `#222222` | Primary button pressed |
| `primary-text` | `#ffffff` | Text on primary |
| `danger` | `#ef4444` | Danger fills and icons |
| `success` | `#22c55e` | Success fills and icons |

- **Text on white:** `#ef4444` (3.8:1) and `#22c55e` (2.3:1) fail AA for small text. For text use `#dc2626` (danger) and `#15803d` (success). Add these as tokens in Chunk 36.
- **Run status:** Pending/Queued gray · Running blue `#2563eb` · Waiting amber `#b45309` · Succeeded success · Failed danger · Cancelled gray with strikethrough icon. Always add an icon or label; never colour alone.
- **Dark mode:** not supported yet. Only add it as a separate token set, never with ad-hoc overrides.

## Spacing, radius, elevation
- 4px base grid: 4, 8, 12, 16, 24, 32, 48.
- Page padding 24px (desktop), 16px (mobile). Card padding 16–24px.
- Radius: 8px for inputs and buttons, 12px for cards and modals, `pill` (9999px) for badges and chips.
- Borders before shadows. One soft shadow (`shadow-product`) for floating layers: menus, popovers, modals and dragged cards.

## Components
- **Buttons:** primary (ink fill), secondary (white, border), ghost (text only), danger (red fill, only for destructive confirms). Height 36px (default), 32px (compact). Loading: spinner inside, width kept, disabled.
- **Inputs:** visible label above, helper or error text below, linked with `aria-describedby`. Focus: 2px `border-focus` ring with offset.
- **Badges:** pill, caption size, tinted background plus text in the status colour.
- **Cards:** white, 1px border, 12px radius; hover raises the border to `border-hover`.
- **Modals:** focus trapped, `Esc` closes, focus returns to the trigger. Destructive modals name the item being deleted.
- **Tables:** sticky header, row hover `tertiary`, tabular numbers, empty and loading rows.
- **Workflow builder nodes:** 240px wide cards. A left accent bar shows the category: trigger ink, condition amber, action blue, AI violet `#7c3aed`, flow control gray. Handles are 10px circles. Selected = 2px ink outline.
- **Icons:** `lucide-react`, 16px inline and 20px in navigation, stroke 1.75.

## Layout
- `AppLayout`: persistent left sidebar (240px, collapsible to 64px), top bar with search (`Ctrl/Cmd+K`), notifications and profile.
- Content max width 1280px. The builder uses full width with three panes: node palette 240px, canvas, config panel 320px.
- Breakpoints: Tailwind defaults (`sm` 640, `md` 768, `lg` 1024, `xl` 1280). Below `md` the sidebar becomes a drawer and the builder is view-only.
- Touch targets ≥ 40px on mobile.

## Motion
- Use `transform` and `opacity` only. Durations: 120ms (press, hover), 200ms (menus, popovers), 250ms (modals). Exits are shorter than entrances.
- Appear from scale 0.97 with a fade, never from 0. No bounce on everyday UI.
- `prefers-reduced-motion: reduce` replaces motion with a fade or nothing.

## Voice
- Plain, specific labels: "Create workflow", "Retry run", not "Submit" or "OK".
- Errors say what happened and what to do next. Never blame the user.
- No unprovable claims ("#1", "100% secure").
