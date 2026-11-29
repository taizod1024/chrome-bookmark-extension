import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = (await readFile(new URL("./extension/app.js", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "");

function setup(initialStorage, searchQuery = "", timers = { setTimeout, clearTimeout }, reducedMotion = { matches: false }, panelColumns = () => []) {
  const storage = new Map(Object.entries(initialStorage));
  const elements = new Map();
  function element() {
    const classes = new Set();
    const listeners = new Map();
    return {
      children: [], clientWidth: 600, scrollWidth: 600, scrollLeft: 0,
      classList: {
        contains: (name) => classes.has(name),
        toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
      },
      style: { setProperty() {} },
      getBoundingClientRect: () => ({ height: 0 }),
      addEventListener: (name, listener) => listeners.set(name, listener),
      dispatch(name) { listeners.get(name)({ target: this, currentTarget: this }); },
    };
  }
  const body = element();
  const document = {
    body,
    title: "chrome bookmark extension",
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, element());
      return elements.get(selector);
    },
    addEventListener() {},
  };
  const bookmarks = {
    getTree: () => new Promise(() => {}),
    ...Object.fromEntries(["onCreated", "onRemoved", "onChanged", "onMoved", "onChildrenReordered", "onImportEnded"]
      .map((name) => [name, { addListener() {} }])),
  };
  const { showStatus, snapshotPanels, animatePanels, setBar } = runInNewContext(`${source}\n({ showStatus, snapshotPanels, animatePanels, setBar: value => { bar = value; } });`, {
    document,
    window: { innerHeight: 800, addEventListener() {} },
    chrome: { bookmarks, runtime: { onMessage: { addListener() {} } } },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    location: { search: searchQuery, href: `https://example.test/index.html${searchQuery}` },
    history: { replaceState() {} },
    URL,
    URLSearchParams,
    ...timers,
    ResizeObserver: class { observe() {} },
    matchMedia: () => reducedMotion,
    getComputedStyle: (element) => ({ backgroundColor: element.backgroundColor, rowGap: "4px", getPropertyValue: () => "80px" }),
    panelColumns,
    visibleBookmarkPanels: () => [],
  });
  return {
    body, document, storage, showStatus, snapshotPanels, animatePanels, setBar, search: elements.get("#search"), rows: elements.get("#rows-options"), columns: elements.get("#columns-select"),
    rowChoices: Object.fromEntries([0, 10, 20, 30].map((value) => [value, elements.get(`#rows-${value}`)])),
    modes: Object.fromEntries(["content", "row", "page"].map((mode) => [mode, elements.get(`#height-${mode}`)])),
  };
}

test("animates panel and header background changes across rerenders", () => {
  const { document, snapshotPanels, animatePanels } = setup({});
  const panels = document.querySelector("#panels");
  function panel(backgroundColor, headerBackground) {
    const header = { backgroundColor: headerBackground, animations: [], animate(frames) { this.animations.push(frames); } };
    return {
      dataset: { folderId: "1" }, backgroundColor, animations: [],
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      querySelector: () => header,
      animate(frames) { this.animations.push(frames); },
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
      dataset: { folderId: "1" }, backgroundColor: "white",
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      querySelector: () => header,
    };
    panels.querySelectorAll = () => [previous];
    const before = snapshotPanels();
    panels.querySelectorAll = () => { throw new Error("animation should be skipped"); };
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
    clearTimeout(id) { pending.delete(id); },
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

test("reflects restored and edited searches in the tab title", () => {
  const { document, search } = setup({}, "?search=azure");
  assert.equal(document.title, "chrome bookmark extension | azure");
  search.value = "web api";
  search.dispatch("input");
  assert.equal(document.title, "chrome bookmark extension | web api");
  search.value = " ";
  search.dispatch("input");
  assert.equal(document.title, "chrome bookmark extension");
  search.value = "";
  search.dispatch("input");
  assert.equal(document.title, "chrome bookmark extension");
});

test("migrates saved column counts and uses eight columns by default", () => {
  for (const [stored, expected] of [["2", "4"], ["3", "4"], ["4", "4"], ["6", "8"], ["8", "8"], ["10", "12"], ["12", "12"], ["invalid", "8"]]) {
    const { columns, storage } = setup({ columns: stored });
    assert.equal(columns.value, expected);
    assert.equal(storage.get("columns"), expected);
  }
  const { columns, storage } = setup({});
  assert.equal(columns.value, "8");
  columns.value = "12";
  columns.dispatch("change");
  assert.equal(storage.get("columns"), "12");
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

test("fit panel height disables the saved row limit without changing its displayed value", () => {
  const { body, storage, rows, rowChoices, modes } = setup({ maxRows: "10", fitPanelHeight: "false" });
  assert.equal(rowChoices[10].checked, true);
  assert.equal(rows.disabled, false);
  assert.equal(body.classList.contains("limit-rows"), true);
  assert.equal(modes.row.checked, true);

  modes.page.checked = true;
  modes.page.dispatch("change");
  assert.equal(rowChoices[10].checked, true);
  assert.equal(rows.disabled, true);
  assert.equal(body.classList.contains("limit-rows"), false);
  assert.equal(storage.get("maxRows"), "10");

  modes.row.checked = true;
  modes.row.dispatch("change");
  assert.equal(rowChoices[10].checked, true);
  assert.equal(rows.disabled, false);
  assert.equal(body.classList.contains("limit-rows"), true);
});

test("restores disabled row control and saved value when fit panel height is already enabled", () => {
  const { body, rows, rowChoices, modes } = setup({ maxRows: "20", fitPanelHeight: "true", noHeightAdjustment: "true" });
  assert.equal(rowChoices[20].checked, true);
  assert.equal(rows.disabled, true);
  assert.equal(body.classList.contains("limit-rows"), false);
  assert.equal(body.classList.contains("no-height-adjustment"), false);
  assert.equal(modes.page.checked, true);
});

test("choosing a bookmark limit updates the saved setting and active limit", () => {
  const { body, storage, rowChoices } = setup({});
  assert.equal(rowChoices[0].checked, true);
  rowChoices[30].checked = true;
  rowChoices[30].dispatch("change");
  assert.equal(storage.get("maxRows"), "30");
  assert.equal(body.classList.contains("limit-rows"), true);
  assert.equal(rowChoices[0].checked, false);
  rowChoices[0].checked = true;
  rowChoices[0].dispatch("change");
  assert.equal(storage.get("maxRows"), "0");
  assert.equal(body.classList.contains("limit-rows"), false);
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
