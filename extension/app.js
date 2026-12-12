import { DATA_URL_PREFIX, bookmarkBar, bookmarkDropIndex, bookmarkFromDrop, bookmarkTooltipText, faviconUrl, findNode, isSafeBookmarkUrl, panelColumns, panelHeaderDestination, tryMoveDestination, visibleBookmarkPanels } from "./model.js";
import { resolveDroppedTitle } from "./tab-title.js";

const $ = (selector) => document.querySelector(selector);
const panels = $("#panels");
const panelScrollbar = $("#panel-scrollbar");
const panelScrollbarContent = $("#panel-scrollbar-content");
const search = $("#search");
let bar;
let editing = false;
let loadVersion = 0;
let dragId = null;
let busy = false;
let openBookmarkTabs = new Map();
let tabSyncVersion = 0;
const DAILY_BOOKMARK_USAGE_KEY = "dailyBookmarkUsage";
const CLIPBOARD_MAX_SIZE = 4000;
const rowOptions = [10, 20, 30, 0];
const storedBookmarkLimit = localStorage.getItem("bookmarkLimit") ?? localStorage.getItem("maxRows");
let bookmarkLimit = rowOptions.includes(Number(storedBookmarkLimit)) ? Number(storedBookmarkLimit) : 0;
if (bookmarkLimit > 0) localStorage.setItem("bookmarkLimit", String(bookmarkLimit));
else localStorage.removeItem("bookmarkLimit");
localStorage.removeItem("maxRows");
const storedColumns = localStorage.getItem("columns");
const columnOptions = [0, 4, 8, 12];
const legacyColumns = { 2: 4, 3: 4, 6: 8, 10: 12 };
const parsedColumns = storedColumns === null ? NaN : Number(storedColumns);
let columns = columnOptions.includes(parsedColumns) ? parsedColumns : legacyColumns[parsedColumns] || 8;

let statusTimer;
function showStatus(message, isError = false) {
  const status = $("#status");
  clearTimeout(statusTimer);
  status.textContent = message;
  status.title = message;
  status.classList.toggle("error", isError);
  status.hidden = !message;
  if (message) statusTimer = setTimeout(() => { status.hidden = true; }, isError ? 4000 : 2000);
}

function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

let bookmarkUsageDate = localDateKey();
let usedBookmarkIds = new Set();

function saveDailyBookmarkUsage() {
  try {
    localStorage.setItem(DAILY_BOOKMARK_USAGE_KEY, JSON.stringify({
      date: bookmarkUsageDate,
      ids: [...usedBookmarkIds],
    }));
  } catch (error) {
    showStatus(`Failed to save today's bookmark usage: ${error.message}`, true);
  }
}

function resetDailyBookmarkUsageIfNeeded() {
  const today = localDateKey();
  if (today === bookmarkUsageDate) return;
  bookmarkUsageDate = today;
  usedBookmarkIds = new Set();
  saveDailyBookmarkUsage();
}

function loadDailyBookmarkUsage() {
  const savedValue = localStorage.getItem(DAILY_BOOKMARK_USAGE_KEY);
  if (savedValue) {
    try {
      const saved = JSON.parse(savedValue);
      if (saved.date === bookmarkUsageDate) {
        if (!Array.isArray(saved.ids) || !saved.ids.every(id => typeof id === "string")) {
          throw new Error("Stored bookmark usage is invalid.");
        }
        usedBookmarkIds = new Set(saved.ids);
      }
    } catch (error) {
      showStatus(`Failed to load today's bookmark usage: ${error.message}`, true);
    }
  }
  saveDailyBookmarkUsage();
}

loadDailyBookmarkUsage();

function clearSearch() {
  search.value = "";
  search.dispatchEvent(new Event("input"));
  search.focus();
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (tag === "button") node.tabIndex = -1;
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setBookmarkLimit(value) {
  bookmarkLimit = value;
  if (value > 0) localStorage.setItem("bookmarkLimit", String(value));
  else localStorage.removeItem("bookmarkLimit");
  updateBookmarkLimitControl();
}

function updateBookmarkLimitControl() {
  const fitPanelHeight = document.body.classList.contains("fit-panel-height");
  const activeLimit = fitPanelHeight ? 0 : bookmarkLimit;
  document.body.classList.toggle("limit-rows", activeLimit > 0);
  if (activeLimit > 0) document.body.style.setProperty("--bookmark-limit", String(activeLimit));
  else document.body.style.removeProperty("--bookmark-limit");
  for (const value of rowOptions) $(`#rows-${value}`).checked = value === bookmarkLimit;
  $("#rows-options").disabled = fitPanelHeight;
}

function setColumns(value) {
  columns = value;
  localStorage.setItem("columns", String(value));
  $("#columns-select").value = String(value);
  document.body.classList.toggle("auto-columns", value === 0);
  $("#flag-no-wrap").disabled = value === 0;
  updatePagePanelHeight();
  updateScrollbar();
}

function updatePagePanelHeight() {
  const toolbarHeight = $(".toolbar").getBoundingClientRect().height;
  const scrollbarHeight = panelScrollbar.getBoundingClientRect().height;
  const availableHeight = window.innerHeight - toolbarHeight - scrollbarHeight - 16;
  const groups = [...panels.children];
  const panelStyles = getComputedStyle(panels);
  const rowGap = parseFloat(panelStyles.rowGap);
  const groupsPerRow = document.body.classList.contains("no-wrap") || columns === 0
    ? Math.max(1, groups.length)
    : columns;
  const rows = Math.max(1, Math.ceil(groups.length / groupsPerRow));
  const rowHeight = Math.max(0, (availableHeight - (rows - 1) * rowGap) / rows);
  const rowHeights = Array.from({ length: rows }, () => `${rowHeight}px`);
  panels.style.setProperty("--page-panel-rows", rowHeights.join(" "));
}

function updateScrollbar() {
  panels.style.setProperty("--columns", String(columns));
  const panelCount = panels.children.length;
  const panelStyles = getComputedStyle(panels);
  const columnGap = parseFloat(panelStyles.columnGap);
  const availableWidth = panels.clientWidth - parseFloat(panelStyles.paddingLeft) - parseFloat(panelStyles.paddingRight);
  const panelWidth = columns === 0
    ? panelCount > 0
      ? Math.max(0, (availableWidth - columnGap * (panelCount - 1)) / panelCount)
      : 160
    : Math.max(100, (availableWidth - columnGap * (columns - 1)) / columns);
  panels.style.setProperty("--panel-width", `${panelWidth}px`);
  const scrollableWidth = Math.max(0, panels.scrollWidth - panels.clientWidth);
  panelScrollbarContent.style.width = `${panelScrollbar.clientWidth + scrollableWidth}px`;
  panelScrollbar.scrollLeft = panels.scrollLeft;
}

panelScrollbar.addEventListener("scroll", () => { panels.scrollLeft = panelScrollbar.scrollLeft; });
panels.addEventListener("scroll", () => { panelScrollbar.scrollLeft = panels.scrollLeft; });
panels.addEventListener("wheel", (event) => {
  const entries = event.target.closest(".entries");
  if (entries && entries.scrollHeight > entries.clientHeight) return;
  const maxScrollLeft = panels.scrollWidth - panels.clientWidth;
  const nextScrollLeft = Math.max(0, Math.min(maxScrollLeft, panels.scrollLeft + event.deltaY));
  if (event.deltaY === 0 || nextScrollLeft === panels.scrollLeft) return;
  event.preventDefault();
  panels.scrollLeft = nextScrollLeft;
}, { passive: false });
new ResizeObserver(updateScrollbar).observe(panels);

function hasUrlDrag(dataTransfer) {
  return dataTransfer && (dataTransfer.types.includes("text/uri-list") || dataTransfer.types.includes("text/plain"));
}

document.addEventListener("dragenter", (event) => {
  if (!dragId && !busy && hasUrlDrag(event.dataTransfer)) document.body.classList.add("external-url-drag");
}, true);
document.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget && (event.clientX <= 0 || event.clientY <= 0
    || event.clientX >= window.innerWidth || event.clientY >= window.innerHeight)) {
    document.body.classList.remove("external-url-drag");
  }
}, true);
document.addEventListener("drop", (event) => {
  document.body.classList.remove("external-url-drag");
  const editable = event.target instanceof Element && event.target.closest("input, textarea, [contenteditable]");
  if (!dragId && hasUrlDrag(event.dataTransfer) && !editable) {
    event.preventDefault();
  }
}, true);

async function loadBookmarks() {
  const version = ++loadVersion;
  try {
    const tree = await chrome.bookmarks.getTree();
    if (version !== loadVersion) return;
    const nextBar = bookmarkBar(tree);
    if (!nextBar) throw new Error("Bookmark bar not found.");
    bar = nextBar;
    render();
  } catch (error) {
    if (version === loadVersion) showStatus(`Failed to load bookmarks: ${error.message}`, true);
  }
}

function bookmarkUrlKey(url) {
  if (!url || !isSafeBookmarkUrl(url)) return null;
  return new URL(url).href;
}

function isBookmarkOpen(bookmark) {
  const url = bookmarkUrlKey(bookmark.url);
  return url !== null && openBookmarkTabs.has(url);
}

function isBookmarkUsedToday(bookmarkId) {
  resetDailyBookmarkUsageIfNeeded();
  return usedBookmarkIds.has(bookmarkId);
}

function markBookmarkUsedToday(bookmark) {
  resetDailyBookmarkUsageIfNeeded();
  if (usedBookmarkIds.has(bookmark.id)) return;
  usedBookmarkIds.add(bookmark.id);
  saveDailyBookmarkUsage();
  updateBookmarkRows();
}

function updateBookmarkRows() {
  resetDailyBookmarkUsageIfNeeded();
  for (const row of panels.querySelectorAll(".bookmark-entry")) {
    const bookmarkIsOpen = isBookmarkOpen({ url: row.dataset.bookmarkUrl });
    row.classList.toggle("bookmark-open", bookmarkIsOpen);
    row.classList.toggle("bookmark-used-today", usedBookmarkIds.has(row.dataset.nodeId));
  }
}

async function refreshOpenBookmarkUrls() {
  const version = ++tabSyncVersion;
  try {
    const tabs = await chrome.tabs.query({});
    if (version !== tabSyncVersion) return;
    openBookmarkTabs = new Map();
    for (const tab of tabs) {
      const url = bookmarkUrlKey(tab.pendingUrl || tab.url);
      if (url && tab.id !== undefined) {
        const matchingTabs = openBookmarkTabs.get(url) || [];
        matchingTabs.push(tab);
        openBookmarkTabs.set(url, matchingTabs);
      }
    }
    updateBookmarkRows();
  } catch (error) {
    showStatus(`Failed to check open tabs: ${error.message}`, true);
  }
}

function makeHandle(node) {
  const handle = element("span", "drag-handle", "⋮⋮");
  let sourceElement;
  handle.draggable = true;
  handle.title = `Drag to move ${node.title || "Untitled"}`;
  handle.setAttribute("aria-label", handle.title);
  handle.addEventListener("dragstart", (event) => {
    if (busy) {
      event.preventDefault();
      return;
    }
    dragId = node.id;
    sourceElement = handle.closest(".bookmark-entry, .panel-header");
    sourceElement?.classList.add("dragging");
    event.dataTransfer.effectAllowed = "copyMove";
    event.dataTransfer.setData("text/plain", node.id);
  });
  handle.addEventListener("dragend", () => {
    sourceElement?.classList.remove("dragging");
    sourceElement = null;
    dragId = null;
    document.querySelectorAll(".drop-active").forEach((item) => {
      item.classList.remove("drop-active");
    });
  });
  return handle;
}

function dropTarget(target, destination) {
  target.addEventListener("dragover", (event) => {
    if (busy) return;
    const external = !dragId && destination.acceptUrl && hasUrlDrag(event.dataTransfer);
    if (!external && (!dragId || !dropMove(dragId, destination, event.ctrlKey))) {
      target.classList.remove("drop-active");
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = external || event.ctrlKey ? "copy" : "move";
    target.classList.add("drop-active");
  });
  target.addEventListener("dragleave", (event) => {
    if (!target.contains(event.relatedTarget)) {
      target.classList.remove("drop-active");
    }
  });
  target.addEventListener("drop", async (event) => {
    if (busy) return;
    if (!dragId && destination.acceptUrl && hasUrlDrag(event.dataTransfer)) {
      event.preventDefault();
      event.stopPropagation();
      target.classList.remove("drop-active");
      await addDroppedBookmark(event.dataTransfer, destination);
      return;
    }
    if (!dragId) return;
    const sourceId = dragId;
    const copy = event.ctrlKey;
    const move = dropMove(sourceId, destination, copy);
    if (!move) {
      event.preventDefault();
      event.stopPropagation();
      target.classList.remove("drop-active");
      dragId = null;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    target.classList.remove("drop-active");
    dragId = null;
    try {
      busy = true;
      const result = copy
        ? await copyNode(findNode(bar, sourceId), move.parentId, move.index)
        : await chrome.bookmarks.move(sourceId, move);
      showStatus(`${copy ? "Copied" : "Moved"} "${result.title || result.url || "Untitled folder"}".`);
      await loadBookmarks();
      highlightItem(result.id);
    } catch (error) {
      showStatus(`Failed to move item: ${error.message}`, true);
      await loadBookmarks();
    } finally {
      busy = false;
    }
  });
}

function highlightItem(id) {
  const item = [...document.querySelectorAll(".bookmark-entry, .panel-header")]
    .find((element) => element.dataset.nodeId === id);
  if (!item) return;
  item.classList.add("move-highlight");
  item.addEventListener("animationend", () => item.classList.remove("move-highlight"), { once: true });
}

function droppedBookmark(dataTransfer) {
  const mozData = dataTransfer.getData("text/x-moz-url").split(/\r?\n/);
  const uriList = dataTransfer.getData("text/uri-list") || mozData[0];
  const plainText = dataTransfer.getData("text/plain");
  const bookmark = bookmarkFromDrop(uriList, plainText, mozData[1] || "");
  const html = dataTransfer.getData("text/html");
  if (html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    const expectedUrl = new URL(bookmark.url).href;
    const link = [...template.content.querySelectorAll("a[href]")]
      .find((anchor) => anchor.href === expectedUrl && anchor.textContent.trim());
    if (link) bookmark.title = link.textContent.trim();
  }
  return bookmark;
}

function setEditing(value) {
  editing = value;
  const toggle = $("#edit-toggle");
  toggle.setAttribute("aria-pressed", String(editing));
  toggle.textContent = editing ? "Done" : "Edit";
}

async function addDroppedBookmark(dataTransfer, destination) {
  busy = true;
  try {
    const bookmark = droppedBookmark(dataTransfer);
    bookmark.title = await resolveDroppedTitle(bookmark);
    const name = window.prompt("Bookmark name", bookmark.title);
    if (name === null) return;
    bookmark.title = name.trim() || bookmark.title;
    const children = await chrome.bookmarks.getChildren(destination.parentId);
    const index = bookmarkDropIndex(children, destination.beforeId);
    const created = await chrome.bookmarks.create({ parentId: destination.parentId, index, ...bookmark });
    showStatus(`Added "${bookmark.title}".`);
    await loadBookmarks();
    highlightItem(created.id);
  } catch (error) {
    showStatus(`Failed to add bookmark: ${error.message}`, true);
    await loadBookmarks();
  } finally {
    busy = false;
  }
}

async function copyNode(node, parentId, index) {
  const created = await chrome.bookmarks.create({ parentId, index, title: node.title, ...(node.url === undefined ? {} : { url: node.url }) });
  for (const child of node.url === undefined ? node.children || [] : []) await copyNode(child, created.id);
  return created;
}

function dropMove(sourceId, destination, copy = false) {
  if (destination.folderHeaderId) return panelHeaderDestination(bar, sourceId, destination.folderHeaderId, copy);
  return tryMoveDestination(bar, sourceId, destination.parentId, destination.beforeId, copy);
}

function editButton(node, field) {
  const isUrl = field === "url";
  const itemName = node.title || node.url || "Untitled";
  const button = element("button", isUrl ? "icon-button url-edit-button" : "icon-button name-edit-button", isUrl ? "URL" : "NAME");
  button.type = "button";
  button.title = `Edit ${isUrl ? "URL" : "name"} for ${itemName}`;
  button.setAttribute("aria-label", button.title);
  button.addEventListener("click", async () => {
    if (busy) return;
    let value = window.prompt(`Edit ${isUrl ? "URL" : "name"} for "${itemName}":`, isUrl ? node.url : node.title);
    if (value === null) return;
    if (isUrl) {
      const input = document.createElement("input");
      input.type = "url";
      input.required = true;
      input.value = value;
      if (!input.checkValidity()) {
        showStatus("Please enter a valid URL.", true);
        return;
      }
      value = input.value;
    }
    busy = true;
    try {
      await chrome.bookmarks.update(node.id, isUrl ? { url: value } : { title: value });
      showStatus(isUrl ? `Updated URL for "${itemName}".` : `Updated name for "${itemName}" to "${value}".`);
      await loadBookmarks();
    } catch (error) {
      showStatus(`Failed to save changes: ${error.message}`, true);
      await loadBookmarks();
    } finally {
      busy = false;
    }
  });
  return button;
}

function deleteButton(node) {
  const isFolder = node.url === undefined;
  const itemName = node.title || (isFolder ? "Untitled folder" : node.url);
  const button = element("button", "icon-button delete-button", "DEL");
  button.type = "button";
  button.title = `Delete ${isFolder ? "folder" : "bookmark"} ${itemName}`;
  button.setAttribute("aria-label", button.title);
  button.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    let folderBookmarks = [];
    try {
      if (isFolder) {
        let currentFolder;
        try {
          [currentFolder] = await chrome.bookmarks.getSubTree(node.id);
        } catch (error) {
          showStatus(`Failed to check folder contents: ${error.message}`, true);
          await loadBookmarks();
          return;
        }
        const children = currentFolder.children || [];
        if (children.some((child) => child.url === undefined)) {
          window.alert("This folder cannot be deleted while it contains child folders.");
          return;
        }
        folderBookmarks = children;
      }
      const message = isFolder
        ? `Delete "${itemName}" and its bookmarks? This cannot be undone.`
        : `Delete "${itemName}"? This cannot be undone.`;
      if (!window.confirm(message)) return;
      const row = button.closest(".bookmark-entry");
      let focusId = null;
      if (row && row.contains(document.activeElement)) {
        const sibling = [row.nextElementSibling, row.previousElementSibling].find(el => el && el.classList.contains("bookmark-entry"));
        focusId = sibling ? sibling.dataset.nodeId : null;
      }
      for (const bookmark of folderBookmarks) {
        await chrome.bookmarks.remove(bookmark.id);
      }
      await chrome.bookmarks.remove(node.id);
      showStatus(`Deleted "${itemName}".`);
      await loadBookmarks();
      if (focusId) panels.querySelector(`.bookmark-entry[data-node-id="${CSS.escape(focusId)}"] .entry-title`)?.focus();
    } catch (error) {
      showStatus(`Failed to delete ${isFolder ? "folder" : "bookmark"}: ${error.message}`, true);
      await loadBookmarks();
    } finally {
      busy = false;
    }
  });
  return button;
}

function addFolderButton(parent) {
  const button = element("button", "icon-button add-folder-button", "ADD");
  button.type = "button";
  button.title = `Add folder to ${parent.title || "Bookmarks bar"}`;
  button.setAttribute("aria-label", button.title);
  button.addEventListener("click", async () => {
    if (busy) return;
    const name = window.prompt("New folder name");
    if (name === null || !name.trim()) return;
    busy = true;
    try {
      await chrome.bookmarks.create({ parentId: parent.id, index: 0, title: name.trim() });
      showStatus(`Added folder "${name.trim()}".`);
      await loadBookmarks();
    } catch (error) {
      showStatus(`Failed to add folder: ${error.message}`, true);
      await loadBookmarks();
    } finally {
      busy = false;
    }
  });
  return button;
}

function openBookmark(event, node) {
  if (node.url.startsWith(DATA_URL_PREFIX)) {
    event.preventDefault();
    markBookmarkUsedToday(node);
    try {
      const base64 = node.url.slice(DATA_URL_PREFIX.length);
      const text = atob(base64);
      navigator.clipboard.writeText(text).then(() => {
        showStatus("Clipboard content restored to clipboard!");
      }).catch(() => {
        showStatus("Failed to copy to clipboard.", true);
      });
    } catch {
      showStatus("Failed to decode clipboard data.", true);
    }
    return;
  }
  if (!isSafeBookmarkUrl(node.url)) {
    event.preventDefault();
    showStatus("This URL is invalid or unsafe and cannot be opened.", true);
    return;
  }
  if (event.type === "click" || (event.type === "auxclick" && event.button === 1)) markBookmarkUsedToday(node);
  if (event.type === "click") {
    const url = bookmarkUrlKey(node.url);
    const openTab = url && openBookmarkTabs.get(url)?.[0];
    if (openTab) {
      event.preventDefault();
      return focusOpenBookmark(openTab);
    }
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      return openBookmarkInNewTab(node.url);
    }
  }
}

async function openBookmarkInNewTab(url) {
  try {
    const tab = await chrome.tabs.create({ url, active: true });
    if (tab.windowId !== undefined) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
  } catch (error) {
    showStatus(`Failed to open bookmark: ${error.message}`, true);
  }
}

async function focusOpenBookmark(tab) {
  try {
    const activeTab = await chrome.tabs.update(tab.id, { active: true });
    if (activeTab.windowId !== undefined) {
      await chrome.windows.update(activeTab.windowId, { focused: true });
    }
  } catch (error) {
    showStatus(`Failed to switch to the open bookmark: ${error.message}`, true);
  }
}

async function openFolderBookmarks(folder) {
  const bookmarks = (folder.children || []).filter(node => node.url !== undefined && isSafeBookmarkUrl(node.url));
  if (!bookmarks.length) {
    showStatus("This folder has no bookmarks to open.");
    return;
  }
  if (!window.confirm(`Open ${bookmarks.length} bookmarks from "${folder.title || "Untitled folder"}" in new tabs?`)) return;
  try {
    await Promise.all(bookmarks.map(bookmark => chrome.tabs.create({ url: bookmark.url, active: false })));
        bookmarks.forEach(markBookmarkUsedToday);
    showStatus(`Opened ${bookmarks.length} bookmarks.`);
  } catch (error) {
    showStatus(`Failed to open bookmarks: ${error.message}`, true);
  }
}

function bookmarkIcon(url) {
  const fallback = () => element("span", "entry-icon", "◆");
  if (url.startsWith(DATA_URL_PREFIX)) return element("span", "entry-icon", "📋");
  if (!isSafeBookmarkUrl(url)) return fallback();
  const icon = element("img", "entry-icon favicon");
  icon.alt = "";
  icon.draggable = false;
  icon.addEventListener("error", () => icon.replaceWith(fallback()), { once: true });
  icon.src = faviconUrl(url, chrome.runtime.getURL("/_favicon/"));
  return icon;
}

function renderEntry(node) {
  const row = element("div", editing ? "entry bookmark-entry editing-entry" : "entry bookmark-entry");
  row.dataset.nodeId = node.id;
  row.dataset.bookmarkUrl = node.url;
  const bookmarkIsOpen = isBookmarkOpen(node);
  row.classList.toggle("bookmark-open", bookmarkIsOpen);
  row.classList.toggle("bookmark-used-today", isBookmarkUsedToday(node.id));
  if (editing) row.append(makeHandle(node));
  dropTarget(row, { parentId: node.parentId, beforeId: node.id, acceptUrl: true });
  row.append(bookmarkIcon(node.url));
  const content = element("div", "entry-content");
  const link = element("a", "entry-title", node.title || node.url);
  link.href = isSafeBookmarkUrl(node.url) ? node.url : "#";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const tooltipText = bookmarkTooltipText(node);
  row.dataset.tooltip = tooltipText;
  link.setAttribute("aria-description", tooltipText);
  link.addEventListener("click", (event) => openBookmark(event, node));
  link.addEventListener("auxclick", (event) => openBookmark(event, node));
  content.append(link);
  row.append(content);
  if (editing) row.append(editButton(node, "title"), editButton(node, "url"), deleteButton(node));
  return row;
}

function renderPanel(folder, entries, isRoot, folderPath = "") {
  const panel = element("section", "panel");
  panel.classList.toggle("no-matches", !entries.length && Boolean(search.value.trim()));
  panel.dataset.folderId = folder.id;
  panel.classList.toggle("bookmarks-bar", isRoot);
  panel.classList.toggle("top-level", folder.parentId === bar.id);
  const header = element("div", "panel-header");
  header.dataset.nodeId = folder.id;
  if (editing) {
    if (!isRoot) header.append(makeHandle(folder));
    dropTarget(header, { folderHeaderId: folder.id });
  }
  const title = element("h3", "panel-title");
  if (isRoot) {
    title.textContent = "Bookmarks bar";
  } else {
    const openAllButton = element("button", "folder-open-button", folderPath);
    openAllButton.type = "button";
    openAllButton.tabIndex = 0;
    openAllButton.title = `Open all bookmarks in ${folderPath}`;
    openAllButton.addEventListener("click", () => openFolderBookmarks(folder));
    title.append(openAllButton);
  }
  setTooltip(title, title.textContent);
  header.append(title);
  if (editing) header.append(addFolderButton(folder));
  if (editing && !isRoot) header.append(editButton(folder, "title"), deleteButton(folder));
  panel.append(header);
  const list = element("div", "entries");
  for (const entry of entries) list.append(renderEntry(entry));
  if (!entries.length) {
    list.append(element("p", "panel-empty", search.value.trim() ? "No matching bookmarks" : "No bookmarks"));
  }
  panel.append(list);
  const endDrop = element("div", editing ? "folder-end-drop" : "folder-end-drop external-only-drop", "FOLDER / BOOKMARK");
  endDrop.title = isRoot
    ? "Drop an item or URL here to add it to the end of the Bookmarks bar"
    : "Drop an item or URL here to add it to the end of this folder";
  dropTarget(endDrop, { parentId: folder.id, acceptUrl: true });
  panel.append(endDrop);
  return panel;
}

// Native title tooltips have a fixed browser delay, so names and URLs use an instant tooltip.
let tooltip;
let tooltipTarget;

function tooltipElement() {
  if (!tooltip) {
    tooltip = element("div", "tooltip");
    tooltip.hidden = true;
    document.body.append(tooltip);
  }
  return tooltip;
}

function setTooltip(target, text) {
  target.dataset.tooltip = text;
  target.setAttribute("aria-description", text);
}

function hideTooltip() {
  if (tooltip) tooltip.hidden = true;
  tooltipTarget = undefined;
}

panels.addEventListener("mouseover", (event) => {
  const target = event.target.closest("[data-tooltip]");
  // Edit-mode controls keep their own native titles.
  if (event.target.closest("button, .drag-handle")) {
    hideTooltip();
    return;
  }
  if (!target || !panels.contains(target) || dragId) return;
  if (target.classList.contains("panel-title") && target.scrollWidth <= target.clientWidth) {
    hideTooltip();
    return;
  }
  tooltipTarget = target;
  tooltipElement().textContent = target.dataset.tooltip;
  tooltip.hidden = false;
});
panels.addEventListener("mouseout", (event) => {
  if (!event.relatedTarget?.closest?.("[data-tooltip]")) hideTooltip();
});
for (const type of ["dragstart", "scroll", "click"]) document.addEventListener(type, hideTooltip, true);

function showFocusTooltip() {
  const target = document.activeElement?.closest?.(".bookmark-entry[data-tooltip]");
  if (!target || !panels.contains(target) || dragId) return;
  tooltipTarget = target;
  tooltipElement().textContent = target.dataset.tooltip;
  tooltip.hidden = false;
}
panels.addEventListener("focusin", showFocusTooltip);
panels.addEventListener("focusout", hideTooltip);
document.addEventListener("scroll", showFocusTooltip, true);

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let introPlayed = false;
const panelAnimation = { duration: 220, easing: "ease-out" };

function snapshotPanels() {
  const rects = new Map();
  for (const panel of panels.querySelectorAll(".panel")) {
    rects.set(panel.dataset.folderId, {
      rect: panel.getBoundingClientRect(),
      element: panel,
      background: getComputedStyle(panel).backgroundColor,
      headerBackground: getComputedStyle(panel.querySelector(".panel-header")).backgroundColor,
    });
  }
  return rects;
}

// Animates panel movement, appearance, removal, and background changes.
function animatePanels(before) {
  if (reducedMotion.matches || document.body.classList.contains("no-animation")) return;
  if (!before.size) {
    if (introPlayed) return;
    introPlayed = true;
    const step = Math.min(40, 600 / panels.querySelectorAll(".panel").length);
    panels.querySelectorAll(".panel").forEach((panel, index) => {
      panel.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { ...panelAnimation, delay: index * step, fill: "backwards" });
    });
    return;
  }
  const seen = new Set();
  for (const panel of panels.querySelectorAll(".panel")) {
    const id = panel.dataset.folderId;
    seen.add(id);
    const previous = before.get(id);
    if (!previous) {
      panel.animate([{ opacity: 0, transform: "scale(0.96)" }, { opacity: 1, transform: "none" }], panelAnimation);
      continue;
    }
    const rect = panel.getBoundingClientRect();
    const dx = previous.rect.left - rect.left;
    const dy = previous.rect.top - rect.top;
    if (dx || dy) panel.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], panelAnimation);
    const header = panel.querySelector(".panel-header");
    for (const [element, from] of [[panel, previous.background], [header, previous.headerBackground]]) {
      const to = getComputedStyle(element).backgroundColor;
      if (from !== to) element.animate([{ backgroundColor: from }, { backgroundColor: to }], panelAnimation);
    }
  }
  for (const [id, { rect, element: old }] of before) {
    if (seen.has(id)) continue;
    const ghost = old.cloneNode(true);
    Object.assign(ghost.style, { position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: "0", pointerEvents: "none", zIndex: "1" });
    document.body.append(ghost);
    const fade = ghost.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.96)" }], panelAnimation);
    fade.finished.then(() => ghost.remove(), () => ghost.remove());
  }
}

function render() {
  if (!bar) return;
  const query = search.value;
  const visiblePanels = visibleBookmarkPanels(bar, query, document.body.classList.contains("keep-folders"));
  const count = visiblePanels.reduce((total, panel) => total + panel.visibleEntries.length, 0);
  const fragment = document.createDocumentFragment();
  for (const column of panelColumns(visiblePanels, document.body.classList.contains("subfolder-stacking"))) {
    const columnElement = element("div", "panel-column");
    for (const panel of column) {
      columnElement.append(renderPanel(panel.folder, panel.visibleEntries, panel.isRoot, panel.path));
    }
    fragment.append(columnElement);
  }
  const before = snapshotPanels();
  const scrollLeft = panels.scrollLeft;
  panels.replaceChildren(fragment);
  panels.scrollLeft = scrollLeft;
  updatePagePanelHeight();
  updateScrollbar();
  animatePanels(before);
  $("#summary").textContent = `${count} bookmarks`;
  const empty = $("#empty");
  empty.hidden = panels.childElementCount > 0;
  empty.textContent = "No matching bookmarks.";
}

for (const value of rowOptions) {
  const radio = $(`#rows-${value}`);
  radio.addEventListener("change", () => {
    if (radio.checked) setBookmarkLimit(value);
  });
}
$("#columns-select").addEventListener("change", (event) => setColumns(Number(event.target.value)));
$("#edit-toggle").addEventListener("click", () => {
  setEditing(!editing);
  showStatus(editing ? "Drag items onto their destination. Use the drop area at the end to move an item into a folder." : "");
  render();
});
$("#clipboard-button").addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    const textSize = new Blob([text]).size;
    if (textSize > CLIPBOARD_MAX_SIZE) {
      showStatus(`Clipboard content is too large (${Math.round(textSize / 1024)}KB). Maximum is 4KB.`, true);
      return;
    }
    const base64 = btoa(text);
    const dataUrl = `${DATA_URL_PREFIX}${base64}`;
    if (bar) {
      let clipFolder = bar.children?.find((child) => child.title === "Clip" && child.url === undefined);
      if (!clipFolder) {
        const confirmed = confirm('Create "Clip" folder to save clipboard content?');
        if (!confirmed) return;
        clipFolder = await chrome.bookmarks.create({
          parentId: bar.id,
          title: "Clip"
        });
      }
      const existingClip = (clipFolder.children || []).find((child) => child.url === dataUrl);
      if (existingClip) {
        showStatus("This clipboard content is already saved.");
        highlightItem(existingClip.id);
        return;
      }
      const firstLine = text.split('\n')[0].substring(0, 100);
      const title = `Clip: ${firstLine}`;
      const created = await chrome.bookmarks.create({
        parentId: clipFolder.id,
        title,
        url: dataUrl
      });
      showStatus("Clipboard saved to bookmarks!");
      await loadBookmarks();
      highlightItem(created.id);
    }
  } catch (error) {
    showStatus("Failed to read clipboard or save bookmark.", true);
  }
});
// The query is kept out of the URL and tab title so it does not end up in browser history.
search.addEventListener("input", render);
$("#search-clear").addEventListener("click", clearSearch);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) updateBookmarkRows();
});
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== "clear-search") return;
  chrome.tabs.getCurrent().then((tab) => {
    if (tab?.id !== message.tabId) return;
    clearSearch();
  }).catch((error) => showStatus(`Failed to clear search: ${error.message}`, true));
});

chrome.tabs.onCreated.addListener(() => refreshOpenBookmarkUrls());
chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === "complete") return refreshOpenBookmarkUrls();
});
chrome.tabs.onRemoved.addListener(() => refreshOpenBookmarkUrls());

for (const name of ["onCreated", "onRemoved", "onChanged", "onMoved", "onChildrenReordered", "onImportEnded"]) {
  chrome.bookmarks[name].addListener(loadBookmarks);
}
const legacyStacking = localStorage.getItem("noSubfolderStacking");
if (legacyStacking !== null) {
  const subfolderStacking = localStorage.getItem("subfolderStacking");
  if (subfolderStacking === null) {
    localStorage.setItem("subfolderStacking", String(legacyStacking !== "true"));
  }
  localStorage.removeItem("noSubfolderStacking");
}
for (const [id, key, className, fallback] of [
  ["#flag-no-wrap", "noWrap", "no-wrap", false],
  ["#flag-keep-folders", "keepFolders", "keep-folders", false],
  ["#flag-no-animation", "noAnimation", "no-animation", false],
  ["#flag-subfolder-stacking", "subfolderStacking", "subfolder-stacking", true],
]) {
  const checkbox = $(id);
  const stored = localStorage.getItem(key);
  checkbox.checked = stored === null ? fallback : stored === "true";
  document.body.classList.toggle(className, checkbox.checked);
  checkbox.addEventListener("change", () => {
    localStorage.setItem(key, String(checkbox.checked));
    document.body.classList.toggle(className, checkbox.checked);
    render();
  });
}
const initialHeightMode = localStorage.getItem("fitPanelHeight") === "true"
  ? "page" : localStorage.getItem("noHeightAdjustment") === "true" ? "content" : "row";
function setPanelHeight(mode) {
  const fitPage = mode === "page";
  const contentHeight = mode === "content";
  localStorage.setItem("fitPanelHeight", String(fitPage));
  localStorage.setItem("noHeightAdjustment", String(contentHeight));
  document.body.classList.toggle("fit-panel-height", fitPage);
  document.body.classList.toggle("no-height-adjustment", contentHeight);
  updateBookmarkLimitControl();
  render();
}
for (const mode of ["content", "row", "page"]) {
  const radio = $(`#height-${mode}`);
  radio.checked = mode === initialHeightMode;
  radio.addEventListener("change", () => {
    if (radio.checked) setPanelHeight(mode);
  });
}
setPanelHeight(initialHeightMode);
window.addEventListener("resize", () => {
  updatePagePanelHeight();
  updateScrollbar();
});
const optionsMenu = $("#options-menu");
document.addEventListener("click", (event) => { if (!optionsMenu.contains(event.target)) optionsMenu.open = false; });
document.addEventListener("keydown", (event) => { if (event.key === "Escape") optionsMenu.open = false; });

const FOCUS_ITEMS = ".bookmark-entry .entry-title";

document.addEventListener("keydown", (event) => {
  if (event.key === "F3" && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    const select = $("#columns-select");
    const count = select.options.length;
    const step = event.shiftKey ? -1 : 1;
    setColumns(Number(select.options[(select.selectedIndex + step + count) % count].value));
    return;
  }
  if (event.key === "F4" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    event.preventDefault();
    $("#edit-toggle").click();
    return;
  }
  if (!editing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (event.key !== "F2" && event.key !== "Delete") return;
  const current = document.activeElement;
  if (!current || !current.matches(FOCUS_ITEMS)) return;
  const row = current.closest(".bookmark-entry");
  const button = row.querySelector(event.key === "F2" ? ".name-edit-button" : ".delete-button");
  if (!button) return;
  event.preventDefault();
  button.click();
});

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const printable = event.key.length === 1 || event.key === "Backspace";
  if (!printable || !document.activeElement?.matches(FOCUS_ITEMS)) return;
  search.focus();
});

document.addEventListener("keydown", (event) => {
  if (!event.key.startsWith("Arrow") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const current = document.activeElement;
  if (!current || !current.matches(FOCUS_ITEMS)) {
    const inField = current && current.matches("input, select, textarea");
    if (inField && !(current === search && event.key === "ArrowDown")) return;
    const panel = panels.querySelector(".panel:hover") || panels.querySelector(".panel .bookmark-entry")?.closest(".panel");
    const first = panel && panel.querySelector(FOCUS_ITEMS);
    if (!first) return;
    event.preventDefault();
    first.focus();
    first.scrollIntoView({ block: "nearest", inline: "nearest" });
    return;
  }
  const rect = current.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  let best = null;
  let bestScore = Infinity;
  for (const candidate of panels.querySelectorAll(FOCUS_ITEMS)) {
    if (candidate === current) continue;
    const r = candidate.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const dx = r.left + r.width / 2 - cx;
    const dy = r.top + r.height / 2 - cy;
    let score;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const forward = event.key === "ArrowDown" ? dy : -dy;
      if (forward <= 4) continue;
      score = forward + Math.abs(dx) * 4;
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const forward = event.key === "ArrowRight" ? dx : -dx;
      if (forward <= 4) continue;
      score = forward * 4 + Math.abs(dy);
    } else continue;
    if (score < bestScore) { best = candidate; bestScore = score; }
  }
  event.preventDefault();
  if (best) {
    best.focus();
    best.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
});
setBookmarkLimit(bookmarkLimit);
setColumns(columns);
loadBookmarks();
refreshOpenBookmarkUrls();
