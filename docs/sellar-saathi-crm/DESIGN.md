# Design System: Sellar Saathi CRM

Screens covered:
- the leads grid, which works like a spreadsheet;
- the pipeline board, which works like a Jira board;
- the lead record;
- the board settings.

Each screen is used by three roles:
- **Sellar admins** (desktop);
- **Sellar callers** (desktop and phone), who see Sellar's own leads only;
- **partner agents** (phone first), who see only their own leads.

The brand tokens come from the SELLAR design system and are not optional.

---

## 1. Visual Theme & Atmosphere

A calm, dense work tool that people keep open all day. The leads screen should feel like a well-kept spreadsheet: gridlines, frozen columns, a cell cursor and sheet tabs. The pipeline should feel like a Jira board: workflow columns, swimlanes, quick filters, and compact cards with a key, an assignee avatar and a priority icon.

Nothing is decorative. Colour only shows state: overdue, hold ending, paid, owner type.

- **Density:** Cockpit Dense (8). Rows are 36px in compact mode and 44px in comfortable mode. Cards are about 96px tall.
- **Variance:** Predictable Symmetric (2). Fixed app shell with a left nav, a top bar and a content area. No hero sections and no marketing layouts.
- **Motion:** Static Restrained (2). Only 120 to 160ms colour and shadow transitions, a 1px press on buttons, and a smooth lift on dragged cards. No looping animations, no staggered list entrances, no shimmer except on loading skeletons. Respect `prefers-reduced-motion`.

---

## 2. Color Palette & Roles

**Surfaces and lines**

- **Canvas Mist** (#EEF2FF) is the app background behind panels.
- **Pure Surface** (#FFFFFF) fills grids, boards, panels and dialogs.
- **Sunken Wash** (#F5F7FF) is used for grid header rows, board columns, input wells and the frozen column background.
- **Hover Wash** (#F8FAFF) is the row and card hover fill.
- **Selection Wash** (#EEF3FF) fills selected rows and the open record row.
- **Hairline** (#EEF2FF) is used for gridlines between cells and rows.
- **Structure Line** (#DFE6FB) is used for panel borders, column borders and card borders.
- **Control Line** (#C9D3EA) is the border of inputs, filter chips and secondary buttons.
- **Strong Control Line** (#7A8AA3) is the hover border on controls.

**Ink**

- **Deep Ink** (#0F172B) is primary text. Never use pure black.
- **Slate Ink** (#45556C) is secondary text and resting icons.
- **Muted Ink** (#5B6B86) is used for captions, timestamps, column headers and empty-cell hints.

**Accent and fixed meanings**

- **Sellar Blue** (#155DFC) is the only accent. It is used for:
  - primary buttons;
  - the active cell cursor;
  - focus rings (2px, 2px offset);
  - selected tabs and toggles;
  - the Sellar owner colour in charts.
- **Partner Magenta** (#C4009A, with tint #FFE8F8) is reserved for partner ownership and holds: the "held for you" ring, partner avatars and the partner chart series. It is never used as a second CTA colour.

**Status colours**

Each status colour always comes with an icon and a word, never colour alone:

| Status | Ink | Tint | Used for |
|---|---|---|---|
| Success | #008236 | #E9FAEF | Paid, on time |
| Warning | #BB4D00 | #FFF3DD | Hold ending, reserved, unassigned |
| Danger | #D5000C | #FFEEF0 | Overdue, breached response time, destructive actions |

**Chart colours.** Sellar (#155DFC) and partners (#C4009A) are the only two categorical series. Measured colour-blind separation is ΔE 16.5. Magnitude uses one blue ramp: #84B9F3, #519CED, #257DE0, #1B64BE, #0F4A96.

**Assignee avatars** are fixed per person and never reused for status: #0F766E, #7C3AED, #B45309.

---

## 3. Typography Rules

- **UI and display font:** Poppins, in 400, 500 and 600. It is the SELLAR brand font and replaces the usual Geist or Satoshi pick.

| Role | Size and weight | Line height |
|---|---|---|
| Page titles | 20 to 22px, 600 | 30px |
| Panel titles | 15px, 600 | 22px |
| Grid cells and body | 13px, 400 | 20px |
| Captions and column headers | 12px, 500, Muted Ink | |

- **Numbers:**
  - Use `font-variant-numeric: tabular-nums` everywhere: money, counts, phone numbers, dates in cells and footer totals.
  - Lead keys and keyboard hints (`SL-1042`, `Esc`, `↵`) use a monospace face (JetBrains Mono, 11 to 12px).
- **Case:** sentence case for every button, header and menu item ("Add lead", not "Add Lead"). Column headers are sentence case too, never letter-spaced uppercase.
- **Copy formatting:**
  - Money is Indian format with ₹ (₹1,02,469; ₹7.4 L).
  - Dates look like "8 Dec, 2:30 pm".
  - Use the `…` character, not three dots.
  - Use curly quotes.
- **Never use** a serif, Inter, or all-caps eyebrows above every section.

---

## 4. Component Stylings

### Shape and depth

- **Corners:** 4px on everything: buttons, inputs, chips, cards, panels, dialogs, avatars. No pills. No 12 to 24px rounding.
- **Shadows:** tinted to the blue canvas, never grey or black.
  - Resting card: `0 1px 2px rgba(21,48,140,.05), 0 2px 6px rgba(21,48,140,.06)`.
  - Popovers, dialogs and dragged cards: `0 12px 32px rgba(21,48,140,.16)`.

### Buttons

Height is 36px on desktop and 44px on phone. The small size is 30px.

| Type | Look |
|---|---|
| Primary | Sellar Blue fill, white text |
| Secondary | White with Control Line border |
| Quiet | No border; Selection Wash fill on hover |
| Danger | Red text with a light red border |

On press, buttons move down 1px. Labels say exactly what the button does: "Save and next", "Give to Sana", "Merge into Om Sai Medical".

### Other controls

- **Filter chips:** 30px tall with Control Line border. They read "Field **Value** ▾". An active chip has a Sellar Blue border, a blue tint and an × to clear it.
- **Segmented controls:** a Sunken Wash track. The selected item is white with a small shadow. Used for view switches (Table / Board / Calendar), density and period.
- **Status chips:** 22px tall, a tint background with ink text. A neutral chip is Sunken Wash with a 1px Structure Line ring.
- **Avatars:** 20 to 24px squares with 4px corners, initials in white. "Unassigned" is a #C9D3EA square with "?".
- **Inputs:**
  - label above, help or error below;
  - 36px tall on desktop and 44px on phone;
  - placeholders show an example and end with `…`, e.g. "Name, shop or phone, e.g. Gupta…";
  - phone inputs use the numeric keypad.
- **Loading:** skeleton rows and cards with the exact final shape, plus a "Loading leads…" line. No spinners.
- **Empty states:** an icon tile, one sentence that explains why it is empty, and one or two actions (e.g. "Clear filters", "Import a list"). They are never blank.
- **Error states:** an inline red banner at the top of the content with what happened, what is kept, and a "Try again" button.
- **Destructive actions** (mark lost, remove lead, change owner, merge, release hold) always open a confirm dialog or bottom sheet that:
  - lists the consequences;
  - needs a reason where the action is logged.

---

## 5. Screen: Leads grid (spreadsheet style)

The leads screen is a spreadsheet for leads, not a list.

**Shell**
- Left nav, 216px.
- Top bar, 56px:
  - page title;
  - a "Check a number" search with a `/` shortcut;
  - the primary "New lead" button.

**Toolbar row**
- View name and row count.
- Filter chips for each active filter, plus "More filters".
- Sort.
- "Group by" (Stage, Owner, Assigned, City, Source).
- Density toggle (Compact 36px / Comfortable 44px).
- "Columns" (show, hide, reorder).
- "Export" (admins only, logged).

**Cell detail bar**, like Excel's formula bar, under the toolbar:
- shows the selected cell's address, e.g. "Gupta Mobile Point › Next step";
- shows its full value;
- the value can be edited there;
- locked fields show a lock icon and the reason, e.g. "Set by Sellar when the shop pays".

**The grid**
- Gridlines on every cell (Hairline). The header row is Sunken Wash and sticky.
- A **row number gutter** (40px, muted, tabular) on the left.
- **Frozen columns:** checkbox and Lead (business name in 500 weight, contact name and phone as a caption below). They stay fixed while the rest scrolls sideways. A soft shadow on the frozen edge shows that content scrolls under it.
- **Columns:**

| Column | Type |
|---|---|
| Owner | Avatar + name |
| Stage | Dropdown chip |
| Temperature | Hot / Warm / Cold icon + word |
| Interest | Plan + ₹ value |
| Assigned | Avatar picker |
| Next step | Date and time; red when overdue |
| Clock | Response timer, or partner hold "9 days left" in magenta, or reservation "6 days to pay" in amber |
| Last touch | |
| Source | |
| City | |
| Tags | |
| Status | Lead / Signed up / Paid / Lost; system set, locked |

- **Column headers:**
  - every header has a ▾ menu: Sort A to Z or Z to A, Filter this column, Group by, Freeze up to here, Hide, Move left or right;
  - columns can be resized by dragging the edge and reordered by dragging the header;
  - a column type icon sits before the name (text, number, date, person, select).
- **Cell cursor:**
  - a single selected cell has a 2px Sellar Blue outline;
  - shift-click or shift-arrow selects a range, which gets a blue tint;
  - **Enter** or double-click edits the cell in place (dropdowns open under the cell; date cells open a small calendar);
  - **Esc** cancels; **Tab** saves and moves right; **Ctrl+C** copies the selected cells as text.
  - Paste into editable cells sets the same value on many rows. It asks first when more than 10 rows change.
  - There is no fill handle, and no free formulas.
- **Conditional formatting:**
  - a light red cell background for an overdue next step or a breached response time;
  - a light amber cell background for a hold ending within 3 days;
  - a green Status chip for Paid.
- **Grouping:** group rows are collapsible and show a count and a ₹ subtotal, e.g. "Interested · 228 leads · ₹7.9 L".
- **Footer row:** sticky, with aggregates per column: count of leads, sum of value, count overdue. Clicking a footer cell picks count, sum or average.
- **Sheet tabs** at the bottom, like Excel sheets, hold saved views: "Open leads", "Unassigned 23", "Due today 61", "Overdue 17", "Holds ending", "Signed up, not paid", plus personal views. A "+" saves the current filters, sort, grouping, columns and density as a new view.
  - Right-click a tab to rename, duplicate, share with the team, or delete.
  - The active tab is white with a blue top border.
  - Views are part of the URL.
- **Bulk action bar:** when rows are checked, a dark bar floats at the bottom centre with "N selected", Assign to…, Stage…, Tag…, Add task, Mark lost…, and "Esc" to clear.
- **Record panel:** clicking a row number or pressing Space opens a 436px panel on the right. The grid stays visible behind it. See section 7.

**Who can do what**
- Partners get the same grid limited to their own leads. They have no Owner column and no Export.
- Callers see Sellar leads only.
- System columns (Owner, Hold, Status) are read-only for everyone except admins, and admin changes ask for a reason.

---

## 6. Screen: Pipeline board (Jira style)

**Header**
- Board name ("Sellar pipeline" or "My pipeline"), a star to favourite it, and "Board settings".
- A view switch: Board / Table (the grid) / Calendar.

**Quick filter row**
- A stack of assignee avatars. Clicking one filters to that person; clicking several combines them.
- Quick filter chips: "Only my leads", "Hot", "Due today", "Overdue", "Holds ending", "Updated today".
- A search box filters cards live.
- "Group by" (swimlanes): None, Assignee, Owner (Sellar / partner), City, Temperature.

**Columns**
- A column is a workflow status: New, Contacted, Interested, Demo, Ready to pay. Then the system statuses Signed up and Paid, which have a lock icon, a slightly greyer column background and the note "Set by Sellar".
- Each column header shows the name, a count, the ₹ total and an optional WIP limit, e.g. "Demo 70 / 80". The header turns amber when the count is over the limit.
- Columns are 248 to 280px wide. The board scrolls sideways.

**Swimlanes**
- Lanes are collapsible horizontal bands with an avatar and name, e.g. "Priya S. · 212".
- An "Unassigned" lane sits at the top with a warning tint.

**Cards (compact)**
- Line 1: the lead key in mono (`SL-1042`) and a temperature icon on the right (flame / sun / snowflake, with an accessible label).
- Line 2: the business name in 500 weight, truncated.
- Line 3: contact and city as a caption.
- Footer row:
  - plan and value chip;
  - next step with a clock icon (red with an alert icon when overdue);
  - the assignee avatar on the right.
- Partner leads show a small magenta hold ring with days left.
- Which fields show on cards is set in Board settings.
- **Dragging:** a card lifts with a stronger shadow and 2deg tilt. The target column highlights with a dashed blue outline. Dropping into a locked column is refused with a shake and a tooltip.
- **Keyboard and tap alternative:** focus a card and press **M**, or use the "Move" button on phone. Either opens a "Move to…" list.
- **Inline create:** a "+ Create lead" button at the bottom of each column opens a one-line inline input (phone or shop name, Enter to save). It runs the duplicate check before saving.
- **Detail view:** clicking a card opens the record view (section 7) as a right panel. It does not navigate away from the board.

**Board settings** (admins for the Sellar board, each partner for their own board), set out like Jira's settings tabs:
- **Columns and statuses:**
  - add, rename, reorder by dragging, set a WIP limit, or delete (only if empty);
  - map each column to a stage;
  - system statuses Signed up and Paid can't be removed or renamed.
- **Card layout:** pick up to 4 fields to show on cards (Plan, Value, City, Source, Next step, Tags, Last touch).
- **Swimlanes:** default grouping.
- **Quick filters:** add your own named filters, e.g. "Jaipur, POS, not called".
- **Card colours:** none, or by temperature. Even when on, colour is only a 3px left edge.

---

## 7. Lead record (panel on desktop, full screen on phone)

The layout follows a Jira issue view: the main content on the left and a fields sidebar on the right.

**Header**
- Key `SL-1042` and business name.
- Contact and phone.
- Up and down arrows to step through the current view.
- Close.
- Action row: **Call** (`tel:` link, primary), **WhatsApp** (`wa.me` link), Reassign, and a ⋯ menu with Change owner…, Merge…, Mark lost….

**Main column**
- An activity composer with tabs Call / WhatsApp / Visit / Note / Task:
  - call outcome chips: Talked, No answer, Busy, Call back, Wrong number;
  - a note box;
  - a next follow-up picker with presets ("Tomorrow, 11:00 am");
  - Save, with the Ctrl + ↵ hint.
- Below the composer, a timeline:
  - filters: All / Calls / Visits / System;
  - each entry has a 28px icon tile for its type, a title, a time and the text;
  - system events (hold started, number checked, signed up, paid, owner changed) are in the same timeline with a shield or lock icon.

**Fields sidebar**

| Field | Notes |
|---|---|
| Stage | Dropdown |
| Temperature | |
| Assigned | Avatar picker |
| Owner | Locked; admins change it with a reason |
| Interest and value | |
| Source and arrived time | |
| City / pincode | |
| GSTIN | |
| Tags | |
| Hold | Magenta ring, "Held for Amit Verma until 17 Dec" |
| Journey | Held → Signed up → Reserved → Paid, set by the system |

The sidebar also holds a Tasks list with checkboxes.

---

## 8. Layout Principles

- **Desktop app shell:** nav (216px), then content (fluid), then an optional panel (436px). Panels overlay the content and never push the grid narrower than 720px.
- **Grids:** use CSS Grid for KPI strips and settings forms. Tables use real `<table>` markup with sticky headers.
- **Spacing:** 4px base. Panel padding 16px. Toolbar gaps 6 to 8px. Section gaps 14 to 16px.
- **Truncation:** long names truncate with an ellipsis and show in full in a tooltip and in the cell detail bar. Flex children get `min-width: 0`.

**Phone (below 768px)**

| Desktop | Phone |
|---|---|
| Leads grid | Stacked lead cards: business, contact, stage chip, plan chip, next step, and a hold ring with a 44px Call button on the right |
| Sheet tabs | A scrolling row of view chips under the search box |
| Pipeline board | Stage tabs across the top (name, count, ₹). Cards for one stage, each with Call, WhatsApp and Move buttons. No drag on phone. |
| Record panel | Full screen, with a 4-button action strip (Call, WhatsApp, Visit, Link) and tabs Activity / Tasks / Details |

- On phone, all tap targets are at least 44px. Bottom nav is Home, Leads, Shops, Earnings, Profile. The main "Add" button sits above the nav and opens a menu: Add lead, Check a number, Share my link, Add task.
- No sideways page scroll on phone. Only the stage-tab and view-chip rows scroll sideways.

---

## 9. Motion & Interaction

- Transitions are 120 to 160ms ease-out on background, border, box-shadow and opacity only. Never `transition: all`.
- Dragged cards and rows use transform only.
- Toasts confirm saves with "Undo" for 6 seconds (stage change, task done, bulk assign).
- Every action has a keyboard path:

| Key | Action |
|---|---|
| `/` | Search |
| `N` | New lead |
| `M` | Move card |
| `1`–`6` | Call outcomes in the calling screen |
| Enter | Edit cell, or save and next |
| Esc | Close or cancel |

- Hover and focus states are always stronger than the resting state. Focus is a visible 2px Sellar Blue ring.

---

## 10. Anti-Patterns (Banned)

- No emojis anywhere.
- No pure black (#000000) and no grey drop shadows. Shadows are blue-tinted.
- No second accent colour. Magenta means "partner", never "button".
- No pills, no 12px+ rounding, no glassmorphism, no gradients, no neon glows.
- No three equal feature cards and no marketing hero. This is a tool.
- No all-caps letter-spaced eyebrows over every block. No em dashes in UI copy. At most one "·" per line.
- No colour-only meaning. Every status has an icon and a word.
- No decorative dots in timelines. Use type icons.
- No spinners. Use skeletons in the final shape.
- No `<div>` buttons and no `href="#"` actions. Call and WhatsApp are real `tel:` and `wa.me` links.
- No silent destructive actions. Confirm with consequences, or give an undo.
- No fake data such as "John Doe", "Acme", "Lorem" or round 50% figures. Use realistic Rajasthan shop data, e.g.:
  - Gupta Mobile Point, Mahesh Gupta, 98290 41235, Jaipur, POS ₹2,999;
  - partners Amit Verma (AMIT4821) and Sana Qureshi;
  - callers Priya S., Rahul K., Anjali M.
- No export, other agents' leads, or owner names for partners. A partner sees "Held by another partner", never the name.
