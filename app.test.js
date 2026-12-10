import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { DATA_URL_PREFIX, isSafeBookmarkUrl } from "./extension/model.js";

const source = (await readFile(new URL("./extension/app.js", import.meta.url), "utf8")).replace(/^import .*;\r?\n/gm, "");

function setup(initialStorage, searchQuery = "", timers = { setTimeout, clearTimeout }, reducedMotion = { matches: false }, panelColumns = () => [], browser = {}) {
  const storage = new Map(Object.entries(initialStorage));
  const elements = new Map();
  function element() {
    const classes = new Set();
    const listeners = new Map();
    return {
      children: [],
      clientWidth: 600,
      scrollWidth: 600,
      scrollLeft: 0,
      querySelectorAll() { return []; },
      classList: {
        contains: name => classes.has(name),
        toggle: (name, enabled) => (enabled ? classes.add(name) : classes.delete(name)),
      },
      style: {
        properties: new Map(),
        setProperty(name, value) { this.properties.set(name, value); },
        removeProperty(name) { this.properties.delete(name); },
      },
      setAttribute(name, value) { this[name] = value; },
      getBoundingClientRect: () => ({ height: 0 }),
      addEventListener: (name, listener) => listeners.set(name, listener),
      dispatchEvent(event) {
        listeners.get(event.type)({ target: this, currentTarget: this });
      },
      focus() {
        this.focused = true;
      },
      dispatch(name) {
        listeners.get(name)({ target: this, currentTarget: this });
      },
    };
  }
  const body = element();
  const document = {
    body,
    title: "Chrome Bookmark Extension",
    createElement: () => element(),
    querySelectorAll() { return []; },
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, element());
      return elements.get(selector);
    },
    addEventListener() {},
  };
  const bookmarks = {
    getTree: () => new Promise(() => {}),
    getChildren: async () => [],
    create: async bookmark => {
      createdBookmarks.push({ id: "created", ...bookmark });
      return createdBookmarks[createdBookmarks.length - 1];
    },
    ...Object.fromEntries(["onCreated", "onRemoved", "onChanged", "onMoved", "onChildrenReordered", "onImportEnded"].map(name => [name, { addListener() {} }])),
  };
  const createdBookmarks = [];
  const tabListeners = {};
  const tabEvents = Object.fromEntries(["onCreated", "onUpdated", "onRemoved"].map(name => [name, {
    addListener: listener => { tabListeners[name] = listener; },
  }]));
  const { showStatus, snapshotPanels, animatePanels, setBar, updateScrollbar, updatePagePanelHeight, addDroppedBookmark, setEditing, isEditing, replaceLoadBookmarks, openFolderBookmarks, refreshOpenBookmarkUrls, isBookmarkOpen, isBookmarkUsedToday, markBookmarkUsedToday, openBookmark } = runInNewContext(`${source}\n({ showStatus, snapshotPanels, animatePanels, setBar: value => { bar = value; }, updateScrollbar, updatePagePanelHeight, addDroppedBookmark, setEditing, isEditing: () => editing, replaceLoadBookmarks: replacement => { loadBookmarks = replacement; }, openFolderBookmarks, refreshOpenBookmarkUrls, isBookmarkOpen, isBookmarkUsedToday, markBookmarkUsedToday, openBookmark });`, {
    document,
    window: { innerHeight: 800, addEventListener() {}, prompt: () => "Renamed bookmark", confirm: message => browser.confirm ? browser.confirm(message) : true },
    chrome: {
      bookmarks,
      tabs: {
        ...tabEvents,
        create: async tab => browser.createTab ? browser.createTab(tab) : tab,
        query: async () => browser.openTabs || [],
        update: async (id, properties) => browser.updateTab ? browser.updateTab(id, properties) : { id, ...properties },
      },
      windows: { update: async (id, properties) => browser.updateWindow ? browser.updateWindow(id, properties) : { id, ...properties } },
      runtime: { onMessage: { addListener() {} } },
    },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    location: { search: searchQuery, href: `https://example.test/index.html${searchQuery}` },
    history: { replaceState() {} },
    URL,
    URLSearchParams,
    Event,
    DATA_URL_PREFIX,
    bookmarkFromDrop: (url, plainText, title) => ({ url, title: title || plainText || "Original title" }),
    bookmarkDropIndex: () => 0,
    isSafeBookmarkUrl,
    resolveDroppedTitle: async bookmark => bookmark.title,
    ...timers,
    ResizeObserver: class {
      observe() {}
    },
    matchMedia: () => reducedMotion,
    getComputedStyle: element => ({ backgroundColor: element.backgroundColor, paddingLeft: "0px", paddingRight: "0px", rowGap: "4px", columnGap: browser.columnGap || "4px", getPropertyValue: () => "80px" }),
    panelColumns,
    visibleBookmarkPanels: () => [],
  });
  return {
    body,
    document,
    storage,
    showStatus,
    snapshotPanels,
    animatePanels,
    setBar,
    updateScrollbar,
    updatePagePanelHeight,
    addDroppedBookmark,
    openFolderBookmarks,
    refreshOpenBookmarkUrls,
    isBookmarkOpen,
    isBookmarkUsedToday,
    markBookmarkUsedToday,
    openBookmark,
    tabListeners,
    setEditing,
    isEditing,
    replaceLoadBookmarks,
    createdBookmarks,
    panels: elements.get("#panels"),
    search: elements.get("#search"),
    rows: elements.get("#rows-options"),
    columns: elements.get("#columns-select"),
    rowChoices: Object.fromEntries([0, 10, 20, 30].map(value => [value, elements.get(`#rows-${value}`)])),
    modes: Object.fromEntries(["content", "row", "page"].map(mode => [mode, elements.get(`#height-${mode}`)])),
  };
}

test("opens only direct safe bookmarks in background tabs after confirmation", async () => {
  const confirmations = [];
  const openedTabs = [];
  const { openFolderBookmarks } = setup({}, "", { setTimeout, clearTimeout }, { matches: false }, () => [], {
    confirm: message => {
      confirmations.push(message);
      return true;
    },
    createTab: async tab => openedTabs.push(tab),
  });
  const folder = {
    title: "Work",
    children: [
      { url: "https://example.test/one" },
      { url: "javascript:alert(1)" },
      { title: "Nested folder", children: [{ url: "https://example.test/nested" }] },
      { url: "https://example.test/two" },
    ],
  };

  await openFolderBookmarks(folder);

  assert.deepEqual(confirmations, ['Open 2 bookmarks from "Work" in new tabs?']);
  assert.deepEqual(openedTabs.map(({ url, active }) => [url, active]), [
    ["https://example.test/one", false],
    ["https://example.test/two", false],
  ]);
});

test("does not open folder bookmarks when confirmation is declined", async () => {
  let opened = false;
  const { openFolderBookmarks } = setup({}, "", { setTimeout, clearTimeout }, { matches: false }, () => [], {
    confirm: () => false,
    createTab: async () => { opened = true; },
  });

  await openFolderBookmarks({ title: "Work", children: [{ url: "https://example.test/" }] });

  assert.equal(opened, false);
});

test("marks bookmarks open in tabs and updates the mark when tabs change", async () => {
  const openTabs = [{ id: 1, url: "https://example.test/one" }];
  const { refreshOpenBookmarkUrls, isBookmarkOpen, tabListeners } = setup(
    {},
    "",
    { setTimeout, clearTimeout },
    { matches: false },
    () => [],
    { openTabs },
  );
  const firstBookmark = { url: "https://EXAMPLE.test/one" };
  const secondBookmark = { url: "https://example.test/two" };

  await refreshOpenBookmarkUrls();
  assert.equal(isBookmarkOpen(firstBookmark), true);
  assert.equal(isBookmarkOpen(secondBookmark), false);

  openTabs.splice(0, 1, { id: 2, pendingUrl: secondBookmark.url });
  await tabListeners.onUpdated(2, { url: secondBookmark.url });
  assert.equal(isBookmarkOpen(firstBookmark), false);
  assert.equal(isBookmarkOpen(secondBookmark), true);

  openTabs.length = 0;
  await tabListeners.onRemoved(2);
  assert.equal(isBookmarkOpen(secondBookmark), false);
});

test("persists bookmarks used today and clears usage from a previous day", () => {
  const { storage, isBookmarkUsedToday, markBookmarkUsedToday } = setup({});
  const bookmark = { id: "42", url: "https://example.test/" };

  assert.equal(isBookmarkUsedToday(bookmark.id), false);
  markBookmarkUsedToday(bookmark);
  assert.equal(isBookmarkUsedToday(bookmark.id), true);

  const restored = setup(Object.fromEntries(storage));
  assert.equal(restored.isBookmarkUsedToday(bookmark.id), true);

  const stale = setup({
    dailyBookmarkUsage: JSON.stringify({ date: "2000-01-01", ids: [bookmark.id] }),
  });
  assert.equal(stale.isBookmarkUsedToday(bookmark.id), false);
  assert.deepEqual(JSON.parse(stale.storage.get("dailyBookmarkUsage")).ids, []);
});

test("updates open marks in place without replacing bookmark rows", async () => {
  const openTabs = [{ id: 1, url: "https://example.test/" }];
  const { refreshOpenBookmarkUrls, panels } = setup(
    {},
    "",
    { setTimeout, clearTimeout },
    { matches: false },
    () => [],
    { openTabs },
  );
  const classes = new Set();
  const row = {
    dataset: { bookmarkUrl: "https://example.test/" },
    classList: {
      toggle(name, enabled) {
        if (enabled) classes.add(name);
        else classes.delete(name);
      },
    },
  };
  panels.querySelectorAll = () => [row];

  await refreshOpenBookmarkUrls();
  assert.equal(classes.has("bookmark-open"), true);

  openTabs.length = 0;
  await refreshOpenBookmarkUrls();
  assert.equal(classes.has("bookmark-open"), false);
});

test("activates an existing tab instead of opening a duplicate bookmark", async () => {
  const calls = [];
  let prevented = false;
  const { openBookmark, refreshOpenBookmarkUrls, isBookmarkUsedToday } = setup(
    {},
    "",
    { setTimeout, clearTimeout },
    { matches: false },
    () => [],
    {
      openTabs: [{ id: 8, windowId: 3, url: "https://example.test/" }],
      createTab: async () => calls.push("create"),
      updateTab: async (id, properties) => {
        calls.push(["activate", id, properties.active]);
        return { id, windowId: 7 };
      },
      updateWindow: async (id, properties) => calls.push(["focus", id, properties.focused, properties.state]),
    },
  );
  await refreshOpenBookmarkUrls();

  const bookmark = { id: "bookmark-8", url: "https://example.test/" };
  await openBookmark({ type: "click", preventDefault: () => { prevented = true; } }, bookmark);

  assert.equal(prevented, true);
  assert.deepEqual(calls, [["activate", 8, true], ["focus", 7, true, undefined]]);
  assert.equal(isBookmarkUsedToday(bookmark.id), true);
});

test("opens a bookmark immediately without a delayed tab switch", async () => {
  const calls = [];
  const delays = [];
  let prevented = false;
  const timers = {
    setTimeout(callback, delay) {
      delays.push(delay);
      callback();
      return delays.length;
    },
    clearTimeout() {},
  };
  const { openBookmark } = setup(
    {},
    "",
    timers,
    { matches: false },
    () => [],
    {
      openTabs: [],
      createTab: async properties => {
        calls.push(["create", properties.url, properties.active]);
        return { id: 12, windowId: 3 };
      },
      updateWindow: async (id, properties) => calls.push(["focus", id, properties.focused]),
    },
  );

  await openBookmark({ type: "click", preventDefault: () => { prevented = true; } }, { id: "bookmark-12", url: "https://example.test/" });

  assert.equal(prevented, true);
  assert.deepEqual(calls, [
    ["create", "https://example.test/", true],
    ["focus", 3, true],
  ]);
  assert.deepEqual(delays, []);
});

test("keeps middle-click navigation immediate", () => {
  const calls = [];
  let prevented = false;
  const { openBookmark } = setup(
    {},
    "",
    { setTimeout, clearTimeout },
    { matches: false },
    () => [],
    {
      openTabs: [],
      createTab: async properties => calls.push(properties),
      updateTab: async (...args) => calls.push(args),
    },
  );

  openBookmark({ type: "auxclick", button: 1, preventDefault: () => { prevented = true; } }, { id: "bookmark-middle", url: "https://example.test/" });

  assert.equal(prevented, false);
  assert.deepEqual(calls, []);
});

test("Ctrl-click on an already-open bookmark switches to its existing tab", async () => {
  const calls = [];
  let prevented = false;
  const { openBookmark, refreshOpenBookmarkUrls } = setup(
    {},
    "",
    { setTimeout, clearTimeout },
    { matches: false },
    () => [],
    {
      openTabs: [{ id: 8, windowId: 3, url: "https://example.test/" }],
      updateTab: async (...args) => calls.push(args),
    },
  );
  await refreshOpenBookmarkUrls();

  await openBookmark({
    type: "click",
    ctrlKey: true,
    preventDefault: () => { prevented = true; },
  }, { id: "bookmark-ctrl", url: "https://example.test/" });

  assert.equal(prevented, true);
  assert.deepEqual(calls.map(([id, properties]) => [id, properties.active]), [[8, true]]);
});

test("clears search text and returns focus to the search field", () => {
  const { document, search } = setup({});
  const clearButton = document.querySelector("#search-clear");
  search.value = "example";

  clearButton.dispatch("click");

  assert.equal(search.value, "");
  assert.equal(search.focused, true);
});

test("dropping a bookmark preserves the current reference or edit mode", async () => {
  const dataTransfer = { getData: type => type === "text/uri-list" ? "https://example.test/" : "" };
  for (const initialMode of [false, true]) {
    const { addDroppedBookmark, createdBookmarks, isEditing, replaceLoadBookmarks, setEditing } = setup({});
    replaceLoadBookmarks(async () => {});
    setEditing(initialMode);

    await addDroppedBookmark(dataTransfer, { parentId: "1" });

    assert.equal(createdBookmarks[0].title, "Renamed bookmark");
    assert.equal(isEditing(), initialMode);
  }
});

test("animates panel and header background changes across rerenders", () => {
  const { document, snapshotPanels, animatePanels } = setup({});
  const panels = document.querySelector("#panels");
  function panel(backgroundColor, headerBackground) {
    const header = {
      backgroundColor: headerBackground,
      animations: [],
      animate(frames) {
        this.animations.push(frames);
      },
    };
    return {
      dataset: { folderId: "1" },
      backgroundColor,
      animations: [],
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      querySelector: () => header,
      animate(frames) {
        this.animations.push(frames);
      },
      header,
    };
  }
  const previous = panel("white", "white");
  panels.querySelectorAll = () => [previous];
  const before = snapshotPanels();
  const current = panel("gray", "darkgray");
  panels.querySelectorAll = () => [current];
  animatePanels(before);
  assert.equal(current.animations[0][0].backgroundColor, "white");
  assert.equal(current.animations[0][1].backgroundColor, "gray");
  assert.equal(current.header.animations[0][0].backgroundColor, "white");
  assert.equal(current.header.animations[0][1].backgroundColor, "darkgray");

  current.backgroundColor = "midgray";
  current.header.backgroundColor = "midgray";
  const reverse = snapshotPanels();
  panels.querySelectorAll = () => [previous];
  animatePanels(reverse);
  assert.equal(previous.animations[0][0].backgroundColor, "midgray");
  assert.equal(previous.animations[0][1].backgroundColor, "white");
  assert.equal(previous.header.animations[0][0].backgroundColor, "midgray");
  assert.equal(previous.header.animations[0][1].backgroundColor, "white");

  const unchanged = snapshotPanels();
  const same = panel("white", "white");
  panels.querySelectorAll = () => [same];
  animatePanels(unchanged);
  assert.equal(same.animations.length, 0);
  assert.equal(same.header.animations.length, 0);
});

test("skips background animations when animation is disabled or reduced motion is requested", () => {
  for (const reduced of [false, true]) {
    const motion = { matches: reduced };
    const { body, document, snapshotPanels, animatePanels } = setup({}, "", { setTimeout, clearTimeout }, motion);
    const panels = document.querySelector("#panels");
    const header = { backgroundColor: "white" };
    const previous = {
      dataset: { folderId: "1" },
      backgroundColor: "white",
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      querySelector: () => header,
    };
    panels.querySelectorAll = () => [previous];
    const before = snapshotPanels();
    panels.querySelectorAll = () => {
      throw new Error("animation should be skipped");
    };
    if (!reduced) body.classList.toggle("no-animation", true);
    animatePanels(before);
  }
});

test("hides status messages after the shortened display time", () => {
  let now = 0;
  let nextId = 0;
  const pending = new Map();
  const timers = {
    setTimeout(callback, delay) {
      const id = ++nextId;
      pending.set(id, { callback, at: now + delay });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
  };
  function advance(ms) {
    now += ms;
    for (const [id, timer] of pending) {
      if (timer.at <= now) {
        pending.delete(id);
        timer.callback();
      }
    }
  }
  const { document, showStatus } = setup({}, "", timers);
  const status = document.querySelector("#status");
  showStatus("Done");
  advance(1999);
  assert.equal(status.hidden, false);
  advance(1);
  assert.equal(status.hidden, true);

  showStatus("Done");
  advance(1000);
  showStatus("Failed", true);
  advance(3999);
  assert.equal(status.hidden, false);
  assert.equal(status.classList.contains("error"), true);
  advance(1);
  assert.equal(status.hidden, true);
});

test("keeps search text out of the tab title and URL", () => {
  const { document, search } = setup({}, "?search=azure");
  assert.equal(document.title, "Chrome Bookmark Extension");
  search.value = "web api";
  search.dispatch("input");
  assert.equal(document.title, "Chrome Bookmark Extension");
});

test("migrates saved column counts and uses eight columns by default", () => {
  for (const [stored, expected] of [
    ["0", "0"],
    ["2", "4"],
    ["3", "4"],
    ["4", "4"],
    ["6", "8"],
    ["8", "8"],
    ["10", "12"],
    ["12", "12"],
    ["invalid", "8"],
  ]) {
    const { columns, storage } = setup({ columns: stored });
    assert.equal(columns.value, expected);
    assert.equal(storage.get("columns"), expected);
  }
  const { body, columns, storage } = setup({});
  assert.equal(columns.value, "8");
  columns.value = "12";
  columns.dispatch("change");
  assert.equal(storage.get("columns"), "12");
  columns.value = "0";
  columns.dispatch("change");
  assert.equal(storage.get("columns"), "0");
  assert.equal(body.classList.contains("auto-columns"), true);
});

test("fits all auto-cols panels in one row without requiring no-wrap", () => {
  const { body, columns, panels, updateScrollbar } = setup({}, "", undefined, undefined, undefined, { columnGap: "6px" });
  columns.value = "0";
  columns.dispatch("change");
  panels.children = Array.from({ length: 13 }, () => ({}));

  updateScrollbar();

  const panelWidth = Number.parseFloat(panels.style.properties.get("--panel-width"));
  assert.equal(panelWidth, (panels.clientWidth - 6 * 12) / 13);
  assert.equal(body.classList.contains("no-wrap"), false);
});

test("disables no-wrap while auto cols is selected and restores it afterward", () => {
  const { columns, document } = setup({ noWrap: "true" });
  const noWrap = document.querySelector("#flag-no-wrap");
  assert.equal(noWrap.checked, true);
  assert.equal(noWrap.disabled, false);

  columns.value = "0";
  columns.dispatch("change");
  assert.equal(noWrap.checked, true);
  assert.equal(noWrap.disabled, true);

  columns.value = "4";
  columns.dispatch("change");
  assert.equal(noWrap.checked, true);
  assert.equal(noWrap.disabled, false);
});

test("migrates and restores subfolder stacking preferences", () => {
  for (const [initial, checked] of [
    [{}, true],
    [{ noSubfolderStacking: "false" }, true],
    [{ noSubfolderStacking: "true" }, false],
    [{ subfolderStacking: "true", noSubfolderStacking: "true" }, true],
    [{ subfolderStacking: "false" }, false],
  ]) {
    const { document, body, storage } = setup(initial);
    const checkbox = document.querySelector("#flag-subfolder-stacking");
    assert.equal(checkbox.checked, checked);
    assert.equal(body.classList.contains("subfolder-stacking"), checked);
    assert.equal(storage.has("noSubfolderStacking"), false);
    if (initial.noSubfolderStacking !== undefined) assert.equal(storage.get("subfolderStacking"), String(checked));
  }
});

test("persists subfolder stacking when the checkbox changes", () => {
  const stackingValues = [];
  const { document, body, storage, setBar } = setup({}, "", { setTimeout, clearTimeout }, { matches: true }, (_, stack) => {
    stackingValues.push(stack);
    return [];
  });
  const panels = document.querySelector("#panels");
  panels.querySelectorAll = () => [];
  panels.replaceChildren = () => {};
  document.createDocumentFragment = () => ({});
  setBar({});
  const checkbox = document.querySelector("#flag-subfolder-stacking");
  for (const checked of [false, true]) {
    checkbox.checked = checked;
    checkbox.dispatch("change");
    assert.equal(body.classList.contains("subfolder-stacking"), checked);
    assert.equal(storage.get("subfolderStacking"), String(checked));
    assert.equal(stackingValues.at(-1), checked);
    const restored = setup(Object.fromEntries(storage));
    assert.equal(restored.document.querySelector("#flag-subfolder-stacking").checked, checked);
  }
});

test("fit panel height disables the saved bookmark limit without changing its displayed value", () => {
  const { body, storage, rows, rowChoices, modes } = setup({ maxRows: "10", fitPanelHeight: "false" });
  assert.equal(rowChoices[10].checked, true);
  assert.equal(rows.disabled, false);
  assert.equal(body.classList.contains("limit-rows"), true);
  assert.equal(body.style.properties.get("--bookmark-limit"), "10");
  assert.equal(modes.row.checked, true);

  modes.page.checked = true;
  modes.page.dispatch("change");
  assert.equal(rowChoices[10].checked, true);
  assert.equal(rows.disabled, true);
  assert.equal(body.classList.contains("limit-rows"), false);
  assert.equal(body.style.properties.has("--bookmark-limit"), false);
  assert.equal(storage.get("bookmarkLimit"), "10");
  assert.equal(storage.has("maxRows"), false);

  modes.row.checked = true;
  modes.row.dispatch("change");
  assert.equal(rowChoices[10].checked, true);
  assert.equal(rows.disabled, false);
  assert.equal(body.classList.contains("limit-rows"), true);
  assert.equal(body.style.properties.get("--bookmark-limit"), "10");
});

test("restores disabled row control and saved value when fit panel height is already enabled", () => {
  const { body, rows, rowChoices, modes } = setup({ maxRows: "20", fitPanelHeight: "true", noHeightAdjustment: "true" });
  assert.equal(rowChoices[20].checked, true);
  assert.equal(rows.disabled, true);
  assert.equal(body.classList.contains("limit-rows"), false);
  assert.equal(body.style.properties.has("--bookmark-limit"), false);
  assert.equal(body.classList.contains("no-height-adjustment"), false);
  assert.equal(modes.page.checked, true);
});

test("keeps page-fit rows within the viewport when columns contain stacked panels", () => {
  const { panels, updatePagePanelHeight } = setup({});
  panels.children = Array.from({ length: 16 }, () => ({ childElementCount: 5 }));
  updatePagePanelHeight();
  assert.equal(panels.style.properties.get("--page-panel-rows"), "390px 390px");
});

test("choosing a bookmark limit updates the saved setting and active limit", () => {
  const { body, storage, rowChoices } = setup({});
  assert.equal(rowChoices[0].checked, true);
  rowChoices[30].checked = true;
  rowChoices[30].dispatch("change");
  assert.equal(storage.get("bookmarkLimit"), "30");
  assert.equal(body.classList.contains("limit-rows"), true);
  assert.equal(body.style.properties.get("--bookmark-limit"), "30");
  assert.equal(rowChoices[0].checked, false);
  rowChoices[0].checked = true;
  rowChoices[0].dispatch("change");
  assert.equal(storage.has("bookmarkLimit"), false);
  assert.equal(body.classList.contains("limit-rows"), false);
  assert.equal(body.style.properties.has("--bookmark-limit"), false);
});

test("keeps the existing content-height preference and persists height mode changes", () => {
  const { body, storage, modes } = setup({ noHeightAdjustment: "true" });
  assert.equal(modes.content.checked, true);
  assert.equal(body.classList.contains("no-height-adjustment"), true);
  assert.equal(body.classList.contains("fit-panel-height"), false);
  modes.page.checked = true;
  modes.page.dispatch("change");
  assert.equal(storage.get("fitPanelHeight"), "true");
  assert.equal(storage.get("noHeightAdjustment"), "false");
  assert.equal(body.classList.contains("no-height-adjustment"), false);
  assert.equal(body.classList.contains("fit-panel-height"), true);
});
