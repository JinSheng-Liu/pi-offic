# 文序（Pi DOCX Studio）Design System

> **Core Ethos**: Editorial Stationery × Precision Desktop Craft (Claude.ai warm paper × Linear surface ladder × Chinese seal ink).
> Every pixel serves reading, typesetting, and calm focus — zero decorative noise, zero border soup, zero generic AI-SaaS templates.

---

## 1. Surface Ladder（表面明度阶梯）

Depth is created primarily by **subtle luminance steps** and **hairline borders**, never heavy drop shadows or harsh solid gray boxes.

### Light Mode — Gallery Pure White（纯净画廊白 + 极淡中性灰层次）
| Tier | Token | Hex / Value | Usage |
| :--- | :--- | :--- | :--- |
| Recessed Stage | `--studio-editor-bg` | `#f3f3f5` | Word A4 纸页与标本样张后方底托 |
| Chrome / Sidebar | `--studio-subtle` | `#f7f7f8` | 左侧导航栏、次级凹槽、键帽底 |
| Primary Canvas | `--studio-surface` | `#ffffff` | 首页、模板库、顶栏、工作台纯白主画布 |
| Elevated Sheet | `--studio-elevated-pill` | `#ffffff` | 浮起卡片、输入卡、模板卡片、弹窗、选中胶囊 |

### Dark Mode — 4-Tier Neutral Obsidian（四阶中性炭墨）
| Tier | Token | Hex / Value | Usage |
| :--- | :--- | :--- | :--- |
| Tier 0 Stage | `--studio-editor-bg` | `#0e0e0f` | Word A4 纸页后方深桌 |
| Tier 1 Canvas | `--studio-surface` | `#131314` | 全站主画布与顶栏 |
| Tier 2 Chrome | `--studio-subtle` | `#18181a` | 左侧边栏与次级面板 |
| Tier 3 Elevated | `--studio-elevated-pill` | `#202023` | 卡片、输入框、弹窗、选中项 |
| Tier 4 Hover | `--studio-control-hover` | `#2b2b2f` | 悬停态控件 |

---

## 2. Single-Voltage Color Discipline（单电压印泥主色）

- **Primary Ink**: Light `#1c1b18` / Dark `#f2f0ea`
- **Muted Ink**: Light `#716d64` / Dark `#969187`
- **Seal Accent（印泥朱砂）**:
  - Light: `#b83a2e` (hover `#9e2e24`, soft `rgba(184, 58, 46, 0.085)`)
  - Dark: `#d95649` (hover `#e4695c`, soft `rgba(217, 86, 73, 0.14)`)
- **Strict Rule**: At most **1–2 accent focal points per viewport** (Primary CTA + Brand Seal / active indicator dot). Secondary navigation, pickers, and status rows MUST stay neutral ink.

---

## 3. Hairline Borders & Radius Scale

- **Borders**: Translucent hairlines only — `--studio-border` (`rgba(24,22,18,0.075)` / `rgba(255,250,240,0.07)`), `--studio-control-border` (`0.10` / `0.095`), `--studio-border-strong` (`0.16`).
- **Radii**:
  - Small controls / nav items / compact buttons: `7px`
  - Cards / folders / composer / popovers: `10px–12px`
  - Dialogs: `14px`

---

## 4. Typography Discipline（排印纪律）

- **Display Titles**: Serif / Editorial display (`--font-serif-display`) at `font-weight: 600`, tight tracking (`-0.015em`).
- **UI Sans**: `--font-sans` with strict 3-weight ladder: `400` body, `500` buttons/nav/labels, `600` section headings. **Avoid heavy `700` bold on UI chrome.**
- **Monospace**: `--font-mono` with `tabular-nums` for step indices (`01/02/03`), counts, sizes, revisions, and `<kbd>` hints.
