<<<<<<< HEAD
# Single Orders Sheet Bot - Chrome extension

This is the Single Orders Sheet Bot as a Chrome extension. You don't need Python, `START_BOT.bat` or port 5050.
It works in your own Chrome and uses the ShipHero login you already have there.
The Python bot in the parent folder still works and is not changed.

## Install (one time)
1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose this `extension` folder. Open `Single_Orders_Sheet_Bot`, then go one more step in to
   `extension`, the folder that has `manifest.json` in it. If you choose `Single_Orders_Sheet_Bot` itself, Chrome says
   "Manifest file is missing or unreadable".
3. Pin **Single Orders Sheet Bot** from the puzzle-piece menu. Click its icon to open the bot in Chrome's **side panel**
   on the right. Click **⤢** at the top of the panel to open it in a full tab instead.
   **Keep the panel open while the bot runs. Closing it stops the run.**
4. Log in to https://shipping.shiphero.com in this Chrome.

After you change any file here, click the **reload ↻** button on the extension card in `chrome://extensions`.

## Google Sheet (one time)
Use the same Apps Script web app as the Python bot (`SheetScript.gs`, a copy is in this folder).
If it is already deployed, paste the same `/exec` link. Otherwise: open the spreadsheet > Extensions > Apps Script,
paste `SheetScript.gs`, then Deploy > New deployment > Web app (**Execute as: Me**, **Who has access: Anyone**).
On the bot page, open **Settings**, paste the link, the password (`shipcube`) and the spreadsheet link, then click **Test connection**.

## Rules > Box rule and Test the rules
- **Box rule** (General) decides the box after your own product rules:
  *Fallback JSON file (every order, combined formula)*, the default, or *Unit rules only*.
  When a product of the order is not in the JSON file, the unit rules are used.
- **Orders table**: shows Order number, Box and Total qty. Click a filter (All / Errors / Completed / Pending), then
  **⧉ Copy** to copy those rows as three columns. You can paste them straight into Google Sheets or Excel.
  Hover over a row to see its items and details.
- **Test the rules**: pick a product from the list (from the JSON file) or type a SKU or name. Set the qty, tick **KIT row**
  for a KIT line, pick the **Box rule to test** and the **Order status**, then click
  **Test**. You see the box, which rule chose it, and each product's box in the JSON file.
- **Order status → box name** is built in. It isn't a rule you edit any more: DRMTLGY or Priority → `DRM 6 x 4 x 3`,
  YHC → `DRM 6 x 4 x 3_Insert_YHC`, LTD → `…_Insert_LTD`, BFCM → `…_insert_Drm_bfcm`, GFS → `…_Insert-GFS`.
- **Product rules** are optional. Add one only when a product must get a different box than the box rule gives.
  They are checked first.

## Light / dark mode
Click the **☾ moon** button at the top right of the bot page to switch between dark and light mode. The button is blue
while dark mode is on. Before you click it the first time, the page follows your Windows / Chrome setting. Chrome
remembers your choice.

## Run
The Run and Rules tabs work the same as in the Python bot: Start, Retry errors, ↻ Retry on a row, Dry run, Load rows,
the cards, the filters and the log.
- **Start** opens a separate Chrome window for ShipHero and processes the orders there. Keep that window and the bot page
  open, and don't minimize the window: Chrome slows down pages in minimized windows.
- If ShipHero asks for a login, log in in that window. The bot waits up to 5 minutes and then continues.
- Closing the ShipHero window or clicking **Stop** stops the run. Unfinished rows go back to Pending.
- Settings, rules and the table are saved in Chrome. They are still there when you open the bot page again.

## KIT products
A KIT row shows quantity `1 kit` and has no location. The real items are the rows **below** it (with a location).
1. When the order opens, the bot finds each KIT's items with the KIT's arrow: it clicks the arrow once, and the rows that
   disappear (the KIT was open) or appear (it was closed) are the KIT's items. An open KIT is opened again right away.
2. It clicks **every item below each KIT**, one click per unit. Normal items come next.
   **The KIT row itself is never clicked.** When every item below it is in the package, the order goes on.
3. If a KIT hides its items while packing, its arrow is clicked once more to show them.
4. The row details and the log show what was clicked for each KIT, for example `KIT 2471: clicked D-2471 x1`.
   Only if NO item is found below a KIT is the KIT row itself packed (last resort), and the log says so.
5. Items in the table are marked `[item of KIT 2471]`. Only these items count toward the box; the KIT row counts 0.

## Settings > Clicking
- **Real mouse clicks as a last try**: when a normal click does nothing, the bot sends a real mouse click (and a real
  Enter key for the search box) through Chrome's debugger. While this is on, Chrome shows a "started debugging this
  browser" bar during the run. This is expected.
- **Cancel downloads and close label tabs**: works like the Python bot. Printing is blocked in the bot window, and
  ShipHero downloads and label tabs are closed while the bot runs.

## Labels (labels & packing slips)
The **Labels** tab saves the shipping label and the packing slip of every order in a row range. It works on
**app.shiphero.com** (log in there first). It has its own **Sub sheet name**, **Order Id column** (optional, opens the
order faster) and **Order number column** (needed: it is the file name), filled from the Run tab the first time.
1. **Save in → Choose folder…** (once; Start opens it by itself when no folder is chosen yet): pick the folder the
   files must go in, e.g. this extension project folder. The extension reads the label / slip links itself (it may read
   any https site for this, because ShipHero's files sit on a storage site).
   Chrome asks once per session to allow editing files there (on Start: click **Allow**). The files are then written
   straight into it: no download, no Save As window. **Use Downloads** goes back to Chrome's Downloads folder.
   If Choose folder does not work in the side panel, open the bot in a full tab (⤢).
2. Fill **Starting row**, **Ending row**, the **Labels folder name** and the **Packing slips folder name**. Both folders are
   made inside the Save in folder (`a/b` makes a sub folder). A folder is only needed when its tick is on.
   With Save in = Downloads, turn off Chrome's "Ask where to save each file" (chrome://settings/downloads), or ShipHero's
   own downloads open a Save As window.
3. Click **⬇ Download labels & slips**.
   - **Step 1** (only rows without an Order Id): searches every order number on one Manage Orders page (~1-2 s each).
   - **Step 2, fast** (like the Selenium label / packing slip scripts): opens `/dashboard/orders/details/<Order Id>`, waits for
     `#shipments_ajax`, takes the first shipment that is not "- Voided", reads its **View** (label) and **Packing Slip**
     links and downloads both at the same time with your Chrome login. **Orders at the same time** (default 3) orders run
     in parallel tabs. A link named Void / Report is never opened.
   - **Step 3, only when a link could not be read or downloaded**: the slow way below, clicking the button. For it the bot:
   - opens it straight from the Order Id column (when filled and the tick is on), otherwise types `#<order number>` in the
     **Search** box of Manage Orders (the **Manage Orders link** with its filters: customer, date, fulfillment status) and opens the order;
   - in the **Shipments** box clicks **View** and saves the label as `<Labels folder>\<order number>-L`;
   - clicks **Packing Slip** and saves it as `<Packing slips folder>\<order number>-P`.
   A second shipment on the same order is saved as `-L-2` / `-P-2`. Files that exist are overwritten.
4. A PDF / image is saved as it is; a page (HTML) is saved as a PDF. The table shows the saved file names, and errors per order.
- An order older than the date filter in the Manage Orders link is not found: widen the filter in the link.
- Chrome shows "started debugging this browser" during the run (real clicks, needed so ShipHero may open the label tab).
- Printing is blocked on app.shiphero.com only while this runs.
- **Download labels & slips** saves the labels and packing slips only. It never merges: use **Merge labels & slips** for that.
- **Error column** (optional): when the run ends, the error message of every failed order is written in this column
  (red cell). Rows that worked are not written. Leave it empty to write nothing.

## Merge file helper (optional, any PC)
**Merge labels & slips** works without it: Chrome asks you once to choose the folder. The helper merges without that
step. It needs Python (https://www.python.org/downloads/, tick "Add python.exe to PATH").
1. Load the extension (Install above) and copy its **ID** from `chrome://extensions` (the 32 letters under
   *Single Orders Sheet Bot*). The Labels log also shows it when the helper is missing.
2. Double-click `native\install_helper.bat` and paste the ID. It finds Python, installs `pypdf` if needed and
   registers the helper for your Windows user (no admin needed).
3. Reload the extension.
Run it again if you move the extension folder, reinstall Python or load the extension again (the ID changes).

## Fallback JSON
The extension has its own copy of `drmtlgy_products_fallback.json` (in `data/`). If the main file changes, go to
Rules > *DRMTLGY fallback JSON products* > **Load a newer JSON file**, or copy the file into `data/` and reload the extension.

## Files
`manifest.json` · `background.js` (icon opens the page) · `dashboard.html/.js/.css` (page + the run) ·
`content.js` (clicks on the ShipHero order page, KIT handling) · `rules.js` (box rules, same as rules.py) ·
`sheet.js` (Google Sheet) · `labels.js` + `noprint.js` (Labels tab) · `data/drmtlgy_products_fallback.json` · `SheetScript.gs`
=======
# My-Projects
Drmtlgy_single orders extesnion
>>>>>>> 25417ca91fdc8e70727b41803ecb87ec1ca8d032
