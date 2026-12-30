# Changelog

Version numbers just increase by one with each release — no semantic
versioning scheme. The version fields in `package.json`, `Cargo.toml`, and
`tauri.conf.json` store it as `N.0.0` for tooling compatibility, but every
release is referred to as "Version N".

## Unreleased

**Getting around**

- Enter glides to the end of the open file instead of jumping there.
- `⌥⇧↑` and `⌥⇧↓` open the previous and next file in the same folder.
- The Content column also lists files Brain can't open, greyed out, so you
  can see everything a folder holds. They never show up in `⌘K` or with
  `⌥⇧↑`/`⌥⇧↓`.
- A new folder goes straight into renaming, as a new file does.
- `⌘K` searches every workspace while the Workspaces column is shown, and
  only the open workspace's files while it's hidden.
- `⌃⌥↑` selects the word first, then the part of the sentence between commas,
  then the whole sentence, then the paragraph. It does the same inside quotes.
- `⌃⌥↑` inside a quote of several sentences selects the sentence first, then
  the whole quote, then the sentence around it, then the paragraph.

**Writing**

- A `#` you just typed sits right next to the cursor and moves further into
  the margin once you type the space, so you can see whether it's there.
- The arrow keys move one visible character at a time. They no longer get
  stuck in the hidden parts of formatted text.
- Backspace next to bold text or a link deletes the last letter instead of
  breaking the formatting.
- `⌘B` and `⌘I` with nothing selected apply to what you type next, and
  pressing them again stops. No more stray asterisks, or a line across the
  page, and bold text stays bold while you type a space.
- A link shows its markdown while the cursor is in it, so you can see and
  change the address. `⌃⇧↓` opens it, as a `⌘`-click (Linux: Ctrl+click) does.
- The text below stays put when you start a new paragraph between two others,
  and the line you're on when it becomes a list or a quote. Lists and quotes
  sit a little closer to the paragraph above them.
- `⌥↑` and `⌥↓` swap whole paragraphs, headings, tables and lists with the one
  next to them, and list items with the item next to them.
- Backspace at the start of a heading makes it a paragraph, and Enter there
  moves it down. Backspace also joins a paragraph onto a heading or list.
- Wrapped lines in lists line up under the text, tasks are checkboxes you can
  click, and a quote has one bar along its whole length.
- A code block keeps its look while you edit it, and the code doesn't move when
  it opens.
- The cursor no longer blinks, has a softer color, and is the same height next
  to quotes. On Linux an old one sometimes stayed behind when you deleted the
  only letter on a line.
- The text no longer jumps as the cursor passes empty lines, and `↑` and `↓`
  stop at the same ones. Enter, Backspace and Delete add or remove one visible
  line at a time there.
- Selecting several paragraphs no longer paints a bar between them.
- `⇧↑`, `⇧↓`, `⇧←` and `⇧→` step over the gap between paragraphs instead of
  stopping in it, and `↑` stays in the same column.
- Spaces around `--` stay as you typed them.
- A click in a code block or diagram opens its source where you clicked, and
  `↓` goes into it instead of over it.
- Typing ` ``` `, or `---` on the first line, adds the closing one right away,
  so the text below no longer turns into code until you've typed it.
- Enter on an empty list item ends the list, and what you type next is a
  paragraph of its own.
- Tab and `⇧Tab` move list items in and out. In a table, Tab goes to the next
  cell and adds a row after the last one.
- "and/or", "24/7" and the like are no longer underlined as file paths.

**Frontmatter**

- The frontmatter table has a quieter, matte look and stops at a fixed
  height. A long list of sources scrolls inside it instead of pushing the
  text down.
- Values can be edited right in the table: click one, type, and Enter saves
  it into the YAML in the style it was written in. Each line is one list
  item; `⇧↩` starts a new one, Escape cancels. Clicking a key, or a nested
  value, still opens the raw YAML.
- A file opens with the cursor below its frontmatter, so the table shows
  right away instead of the raw YAML.
- Clicking just above or below the table, or on the canvas around the page,
  puts the cursor below the frontmatter and leaves the table a table. A
  click on a key opens the raw YAML at that line.

**Never losing text**

- What you type is saved when you switch files, change mode, rename or move
  the file, or close the window, however soon after typing. Before, anything
  from the last second and a half could be dropped.
- Saves come sooner, and also while you type without a pause.
- A save that fails is shown and retried, and text that can't be saved is
  still there after a restart.
- If another program changed the file, Brain asks before saving over it.
- Undo no longer reverts a change another program made to the file.
- Renaming a file to a name that's taken no longer replaces the other file.
- Saving keeps symlinks and file permissions.

**Starting up**

- The window appears right away, however large your workspaces are, and in
  your colors from the first frame: no more gray and white flashes before a
  dark or custom background.

**Fixes**

- Files open where you left them again, also when going back and forward with
  `⌃⌥←` and `⌃⌥→`. The positions had stopped being saved.
- Each workspace has a language, in its right-click menu: English, German or
  French. It sets the quotes, dashes and hyphenation. A file can have its own,
  in the same place in its menu, saved as `lang:` in its frontmatter.
- Changing `lang:` in the frontmatter updates all quotes and dashes at once.
- The header row has one background color across all columns; the editor's
  toolbar and the right sidebar's header stood out in dark mode.

- In the Page (A4) view, the line you're typing stays where it is on screen
  at the end of a document too: there's blank desk to scroll into above and
  below the sheet, as in fullscreen. Scrolling to either end always leaves a
  strip of the page in sight, in fullscreen too.

- Scrolling fast through a document with tables no longer throws you back to
  an earlier place.
- Clicking and selecting text below a table, code block or diagram lands
  where you click. Each one above used to push the cursor further off.

## Version 12

**Getting around**

- Brain remembers where you were in every file, CSV tables included, and
  opens long documents there without jumping.
- `⌃⌥←` and `⌃⌥→` go back and forward through the files you opened.
- Enter with nothing focused, or on the open file's row in the file list,
  puts the cursor at the end of the text.
- The file column shows the name of the selected workspace.
- A new file goes straight into renaming.

**Writing**

- Typing in long documents is much faster.
- You can leave as many empty lines as you like. Only the one between two
  paragraphs is still shown as paragraph spacing.
- `⌃⌥↑` selects the word, sentence, paragraph and then the whole document,
  `⌃⌥↓` goes back a step.
- Punctuation stays on the line of the word it belongs to.
- Selected text has a soft gray tint instead of the system blue.

**Text size and width**

- `⌘+`, `⌘-` and `⌘0` resize only the document. The columns and toolbar
  around it keep their size.
- They now work in CSV tables too, and scale rows and columns with the
  text. Tables and text files each keep their own size.
- The width shortcuts `⇧⌘1` to `⇧⌘4` work on every keyboard layout. A4 is
  now called Page.

**Fixes**

- Files open and save without a network connection.
- Editing a table cell always writes to the right place, even if the
  table has moved in the meantime.
- Linux: the app no longer looks squashed in half of the screen, reading
  files no longer holds up typing, and "Reveal in File Manager" works.

## Version 11

**CSV tables**

- `.csv` files show up in the file tree and the `⌘K` palette and open as
  a table. "New CSV" in the file tree's menu starts one with three
  columns to type into.
- Typing replaces the cell, as in a spreadsheet. Enter commits, Tab moves
  right, `⇧↵` or `⌥↵` adds a line break inside the cell, and Escape
  cancels. Cut, copy, paste and undo work as usual.
- `⌥` + arrow inserts a row or column next to the cursor. The right-click
  menu inserts, deletes and renames rows and columns.
- Sort by any column from its header. Sorting only changes the view, the
  file keeps its order.
- Drag column edges to resize them. Columns of numbers are right-aligned.
  Word wrap (`⌥Z`) shows long cells in full.
- `⌘↵` opens the current row as a sheet, one field per column.
- Edits save on their own, as in notes, and are also saved when you close
  the file or open another one. If another program changes the file, it
  reloads, or asks first when you have unsaved edits.

**Typing without jumps**

- Starting a new paragraph at the end of a document no longer shifts the
  text above it on the first keystroke.
- `⇧↵` no longer flashes a backslash at the end of the line while the new
  line is still empty.
- Backspace at the start of a line made with `⇧↵`, or Delete at the end of
  the line before it, removes the whole line break. It used to leave a
  stray backslash behind.

**App icon**

- Brain has a new pixel floppy disk icon.

## Version 10

**A4 pages**

- The A4 width now shows the document as separate sheets of paper, with
  the canvas between them, instead of a page count in the toolbar. Pages
  break between paragraphs the way the PDF export lays them out; a
  paragraph that doesn't fit moves to the next sheet whole.
- The A4 sheet keeps its width in a narrow window and scrolls sideways
  instead of shrinking. Wide tables stay inside the sheet.

**Colors**

- Custom colors: pick a background (presets, a color picker or a hex
  value) and set the text contrast, with its WCAG rating shown as you
  drag. Switch them on and off with `⇧⌘B`.
- Settings now open with `⌘,` and from the `⌘K` palette.

**Picking up where you left off**

- Brain reopens the folder and file you had open when you quit, scrolled
  to the same place, at the same width.
- A remembered file that was deleted or moved since goes back to "Select
  a file" instead of loading forever.
- Every other file you open starts at the top.

**Toolbar and fullscreen**

- In a narrow window the toolbar's Layout, Mode and View buttons fold
  into dropdown menus instead of squeezing into each other.
- Clicking the blank canvas or the sheet's margins puts the cursor in
  the nearest spot in the text.
- In fullscreen the blank space above and below the text is canvas, so
  the sheet keeps its own size.

**PDF export**

- Bare email addresses and web addresses are exported as clickable
  links.

## Version 9

**Editor**

- A new A4 width shows the document at the width of a printed page, with
  its length in pages next to the width buttons. The count uses the PDF
  export's own layout, without images or diagrams. A4 is in the toolbar
  and the `⌘K` palette.
- Email addresses and bare web addresses stay visible as you type them.
  They used to vanish as soon as they were recognized as links. They now
  show as links and open with ⌘-click.

**Files changed by other programs**

- When another program rewrites the open file, the new text comes in
  where you are. The editor no longer jumps to the top of the file.
- The "changed on disk" notice only appears when the file really changed.
  It sometimes appeared on the first edit of a file nobody else had
  touched.
- While that notice is up, nothing is saved, so "Reload" really does bring
  in the other program's version. "Keep mine" saves your text.

## Version 8

**Fullscreen**

- Typewriter scrolling now holds anywhere on screen. Fullscreen has a
  screenful of blank paper above and below the text, so even a document's
  first or last line can be scrolled to wherever you want to write.
- The active line no longer jumps when the first key you press is Enter.
- The title bar is hidden.
- Escape now leaves fullscreen while the cursor is in the document. It used
  to do nothing there. Escape in a table cell still only cancels the edit.

## Version 7

**Explore**

- A new fourth mode on `⌘2` draws the open workspace as a graph: every
  markdown file is a dot, and every link between two of them is a line.
  Only links you can follow inside the workspace become lines. Write and
  Review move to `⌘3` and `⌘4`.
- The graph shows one workspace at a time, following the sidebar selection,
  and names it next to the note and link counts.
- A wiki's `index.md`, `log.md` and `CLAUDE.md` are left out of the graph.
  The index links to every page and would otherwise be the biggest hub for
  being a table of contents. Links to them still resolve.

**Editor**

- Real paragraphs: blank separator lines collapse into paragraph spacing
  and the caret skips them. Enter starts a new paragraph, Shift+Enter
  inserts a line break, and Backspace/Delete join paragraphs across the
  gap.
- YAML frontmatter at the top of a file renders as a full-width key/value
  table with a thin silver grid. Lists show one item per line. Put the
  caret in it to edit the raw YAML.

**Workspaces**

- Folders holding dependencies and build output (such as `node_modules`)
  are skipped everywhere: the Content column, the `⌘K` palette, the
  workspace summary line and the graph.

**Ideate**

- Autoscroll keeps the end of a streamed answer in view instead of
  stopping a line or two short.

## Version 6

**Ideate**

- The research agent's answers now render as markdown instead of raw text —
  headings, lists, tables, task lists, code blocks, quotes and links all
  come out formatted. Links open in your browser; images are never fetched,
  so the alt text stands in for them. Your own messages stay exactly as you
  typed them.

**Layout**

- The page has breathing room above and below it in the normal view, so it
  reads as a sheet sitting on a surface rather than starting flush under
  the toolbar. Fullscreen is unchanged.
- The Workspaces column no longer prints the shared parent folder as a
  heading above a group of workspaces. The ordering is the same; the path
  is just not shown.

**Development**

- `pnpm demo` launches the app against a set of fictional demo workspaces
  for screenshots, leaving your real workspace list untouched. It works
  through `BRAIN_WORKSPACE_STORE`, which points the app at a different
  workspace file inside its own data directory.

## Version 5

A redesign of the three-column layout, and a new typeface for the writing
area.

**Content column**

- The file list is now a real folder tree: disclosure chevrons, an icon on
  every file, and no preview sub-line under each name. Folders come first
  at every level, then files, each ordered naturally by name — so
  "Chapter 2" sorts before "Chapter 10" rather than after it.
- Drag and drop moves both files *and* folders into any folder. Dropping
  onto the tree's background moves an entry back out to the workspace
  root. A folder can't be dropped into itself or into one of its own
  subfolders.
- Double-click a folder to rename it, the same as files already did.
- Right-click a folder for New File, New Folder, Rename, Reveal in Finder
  and Delete; right-click the empty space below the tree to create at the
  workspace root. New File and New Folder buttons sit in the column header.
- Arrow keys walk the whole tree: up/down through every visible row, right
  to open a folder or step into it, left to close it or step back out to
  its parent, Home/End for the ends. Focus is shown with a ring and is
  deliberately separate from the selection — Enter opens the focused file.
- Jumping to a file from `⌘K` now opens every folder between the workspace
  root and that file and scrolls it into view, instead of re-rooting the
  column onto the file's parent folder (which also left the Workspaces
  column with nothing selected).
- The per-row separator lines are gone; nesting is carried by indentation
  and one guide line per open folder.
- The "include subfolders" toggle has been removed — a collapsed folder
  already hides its contents, which is all it did.

**Typography**

- The writing area is set in Charter, a crisper screen serif than the
  previous New York, at a slightly larger reading size.
- Headings now follow the law of proximity: the space above a heading is
  larger than the space below it, so a heading groups with the text it
  introduces instead of floating between two blocks. Scaled by level — an
  h1 gets a longer run-up than an h4.
- Paragraph spacing is tighter, so a run of paragraphs reads as one block
  of thought. The last paragraph before a heading, a list, or the end of
  the document keeps a little more room to close the group off. Blank
  lines inside fenced code, frontmatter, tables and quotes are untouched.

**Layout**

- The window opens larger (1680×1000), and the writing column is wider —
  a 1000px page, centered in its pane with even margins rather than sitting
  flush against the Content column.
- The Workspaces and Content columns are wider too, enough for a
  workspace's path and stats line and for a dated filename one level deep.
- All three column headers share one baseline grid, so their labels line
  up across the window.
- Switching width presets (`⇧⌘1/2/3`) no longer animates.
- The current workspace shows an open folder icon.

**Editor**

- A file edited by another program now folds into the open document in
  place, keeping your scroll position, cursor and undo history, instead of
  reloading the editor from the top. If the file has unsaved changes you
  still get the conflict banner.

**Fixes**

- A short document now fills the full height of the writing pane. It
  previously stopped short of the bottom, leaving a strip of the canvas
  showing below it.
- Wide tables no longer run past the right edge of the writing pane.

## Version 4

**Sidebar**

- Double-click a file or workspace folder to rename it inline. `⌘⇧R` renames
  the selected file (or, with no file open, the selected workspace folder),
  and "Rename File" is available in the command palette.
- Files can now be dragged onto subfolders in the Content column, not just
  onto workspace roots. The target folder expands after the drop so the
  moved file stays in view.

**App**

- A small version badge sits in the top-right corner of the title bar.
- The `brain` command-line launcher now ships inside the app bundle
  (`Brain.app/Contents/Resources/bin/brain`); symlink it into your `PATH`
  once and it keeps working across updates. See the README.

## Version 3

**Editor**

- Reworked typewriter scrolling so it only kicks in while you're typing
  across multiple rows. Clicking around, fixing a word here and there,
  marking text, arrow-key navigation, paste, and undo/redo no longer move
  the page.
- The active line now stays wherever it is on screen when you start
  typing, instead of being pulled to a fixed 60% mark — scroll the line to
  where you want it, and it stays there as new rows come in.
- Scrolling the page yourself while typing always wins: the next keystroke
  simply picks up the cursor's new position.

**Export**

- New "Copy to clipboard" option in the export menu and the Cmd+K palette
  (Export section) — puts the file's markdown source on the clipboard.

## Version 2

**CLI**

- `brain <folder>` from a terminal opens that folder as a workspace root —
  works for a fresh launch and for a launch while Brain is already running.

**Editor**

- Fixed the editor's typewriter-scroll effect fighting mouse drag-selection
  and Shift+Arrow keyboard selection, which could spike the scroll position
  to the top of the document mid-selection.
- Fixed the scroll position jumping after editing a table cell.
- Fixed a layout jump when a horizontal rule (`---`) line was selected —
  it no longer swaps between its rendered line and raw text.
- Fixed markdown formatting (`##`, `**`, etc.) sometimes staying unrendered
  on a freshly opened file until an edit or selection change forced a
  refresh.
- Tables no longer stretch to fill the full pane width when their content
  doesn't need it; wide tables still get the full pane and scroll
  horizontally.
- Removed the outline/focus-ring artifacts shown while editing a table
  cell.
- Disabled scroll-bounce (rubber-banding) everywhere except the main
  writing area, and contained the writing area's own bounce so it no
  longer drags the rest of the window along with it.

**Window & layout**

- Fixed the window briefly showing a blank grey flash when returning to
  Brain after it sat in the background for a while.
- The native window title now shows a breadcrumb of the current
  workspace, folder path, and open file (e.g. `Notes → 2026 → today`).
- Added a silver title bar strip separating the native title area from
  the app's own header row.
- The Workspaces and Content column headers now stay fixed in place while
  their lists scroll underneath, instead of scrolling away.
- Squared off the selected workspace row's background instead of rounding
  it, with a thin top/bottom border.

## Version 1

- Initial release: a fast, minimalistic markdown reader/editor for macOS.
