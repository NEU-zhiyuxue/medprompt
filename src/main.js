(function () {
  function invoke(cmd, args) {
    const core = window.__TAURI__ && window.__TAURI__.core;
    if (!core || typeof core.invoke !== "function") {
      return Promise.reject(new Error("Tauri API unavailable"));
    }
    return core.invoke(cmd, args);
  }

  function listen(event, handler) {
    const ev = window.__TAURI__ && window.__TAURI__.event;
    if (!ev || typeof ev.listen !== "function") {
      return Promise.resolve(() => {});
    }
    return ev.listen(event, handler);
  }

  const STORAGE_KEY = "medprompt.scripts.v1";
  const SETTINGS_KEY = "medprompt.settings.v1";
  const HOTKEYS_KEY = "medprompt.hotkeys.v1";
  const $ = (id) => document.getElementById(id);

  const HOTKEY_DEFS = [
    { action: "prev", label: "上一页" },
    { action: "next", label: "下一页" },
    { action: "playPause", label: "播放/暂停" },
    { action: "reset", label: "复位" },
    { action: "toggle", label: "开关提词" },
    { action: "rewind", label: "回退滚动" },
    { action: "forward", label: "前进滚动" },
    { action: "speedUp", label: "加速" },
    { action: "speedDown", label: "减速" },
    { action: "fontUp", label: "放大字号" },
    { action: "fontDown", label: "缩小字号" },
  ];

  const DEFAULT_HOTKEYS = {
    prev: "Control+Alt+Shift+[",
    next: "Control+Alt+Shift+]",
    playPause: "Control+Alt+Space",
    reset: "Control+Alt+R",
    toggle: "Control+Alt+Shift+W",
    rewind: "Control+Alt+U",
    forward: "Control+Alt+J",
    speedUp: "Control+Alt+Shift+=",
    speedDown: "Control+Alt+Shift+-",
    fontUp: "Control+Alt+=",
    fontDown: "Control+Alt+-",
  };

  const MOD_CODES = new Set([
    "ControlLeft",
    "ControlRight",
    "AltLeft",
    "AltRight",
    "ShiftLeft",
    "ShiftRight",
    "MetaLeft",
    "MetaRight",
  ]);

  let richEditor = null;

  const els = {
    list: $("script-list"),
    title: $("script-title"),
    fontSize: $("font-size"),
    fontSizeVal: $("font-size-val"),
    speed: $("speed"),
    speedVal: $("speed-val"),
    lineHeight: $("line-height"),
    lineHeightVal: $("line-height-val"),
    bgOpacity: $("bg-opacity"),
    bgOpacityVal: $("bg-opacity-val"),
    textColor: $("text-color"),
    bgColor: $("bg-color"),
    hideCapture: $("hide-capture"),
    compact: $("compact"),
    frosted: $("frosted"),
    noBg: $("no-bg"),
    showGuide: $("show-guide"),
    loopPlay: $("loop-play"),
    listPlay: $("list-play"),
    mirrorX: $("mirror-x"),
    smartPause: $("smart-pause"),
    overlay: $("prompt-overlay"),
    promptPage: $("prompt-page"),
    promptStatus: $("prompt-status"),
    promptCard: $("prompt-card"),
    promptGuide: $("prompt-guide"),
    promptScroller: $("prompt-scroller"),
    promptContent: $("prompt-content"),
    followMode: $("follow-mode"),
  };

  let scripts = [];
  let activeId = null;

  let launch = null;
  let pages = [];
  let pageIndex = 0;
  let playing = false;
  let offset = 0;
  let speed = 36;
  let lastTs = 0;
  let raf = 0;
  let voiceOpen = false;
  let audioCtx = null;
  /** 手动切页后短时忽略自动跟页 */
  let followIgnoreUntil = 0;
  let lastPptIndex = null;
  let analyser = null;
  let micStream = null;
  let voiceLevel = 0;

  function uid() {
    return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function hexToRgba(hex, alpha) {
    const h = String(hex || "#F4FAFC").replace("#", "");
    const full =
      h.length === 3
        ? h
            .split("")
            .map((c) => c + c)
            .join("")
        : h.padEnd(6, "0").slice(0, 6);
    const n = Number.parseInt(full, 16);
    if (Number.isNaN(n)) return `rgba(244, 250, 252, ${alpha})`;
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }

  function parseHex(hex) {
    const h = String(hex || "#F4FAFC").replace("#", "");
    const full =
      h.length === 3
        ? h
            .split("")
            .map((c) => c + c)
            .join("")
        : h.padEnd(6, "0").slice(0, 6);
    const n = Number.parseInt(full, 16);
    if (Number.isNaN(n)) return { r: 244, g: 250, b: 252 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  /** 提词进行中也可改色：写到卡片/顶栏，并盖过 CSS */
  function applyPromptAppearance() {
    if (!launch || !els.promptCard) return;
    const s = collectSettings();
    const clearBg = !!s.noBg;
    const frosted = !clearBg && !!s.frosted;
    const opacity01 = clearBg ? 0 : Math.max(0, Math.min(1, s.bgOpacity / 100));

    launch.textColor = s.textColor;
    launch.bgColor = s.bgColor;
    launch.bgOpacity = opacity01;
    launch.noBg = clearBg;
    launch.frosted = frosted;
    launch.fontSize = s.fontSize;
    launch.lineHeight = s.lineHeight / 100;
    launch.mirrorX = s.mirrorX;
    launch.showGuide = s.showGuide;
    launch.speed = s.speed;
    speed = s.speed;

    els.promptContent.style.fontSize = `${launch.fontSize}px`;
    els.promptContent.style.lineHeight = String(launch.lineHeight);
    els.promptContent.style.setProperty("color", launch.textColor, "important");
    els.promptGuide.hidden = !launch.showGuide;
    els.overlay.classList.toggle("mirror-x", !!launch.mirrorX);
    els.overlay.classList.toggle("clear-bg", clearBg);
    els.overlay.classList.toggle("frosted", frosted);
    document.documentElement.classList.toggle("prompting-clear", clearBg);

    // 整层链路透明，只让卡片/顶栏吃用户选的颜色（避免窗体深蓝从缝里露出来）
    document.documentElement.style.setProperty("background", "transparent", "important");
    document.body.style.setProperty("background", "transparent", "important");
    const shell = document.querySelector(".app-shell");
    if (shell) shell.style.setProperty("background", "transparent", "important");

    const cardBg = clearBg ? "transparent" : hexToRgba(launch.bgColor, opacity01);
    els.promptCard.style.setProperty("background", cardBg, "important");
    els.promptCard.style.setProperty("background-color", cardBg, "important");
    els.overlay.style.setProperty("background", "transparent", "important");
    if (els.promptScroller) {
      els.promptScroller.style.setProperty("background", "transparent", "important");
    }
    if (els.promptContent) {
      els.promptContent.style.setProperty("background", "transparent", "important");
    }
    const stage = $("prompt-stage");
    if (stage) stage.style.setProperty("background", "transparent", "important");

    const chrome = document.querySelector(".prompt-chrome");
    if (chrome) {
      const { r, g, b } = parseHex(launch.bgColor);
      // 顶栏：同色略加深，仍跟「背景」色走，不再写死深蓝
      const cr = Math.round(r * 0.55 + 20);
      const cg = Math.round(g * 0.55 + 20);
      const cb = Math.round(b * 0.55 + 24);
      chrome.style.setProperty(
        "background",
        `rgba(${Math.min(255, cr)}, ${Math.min(255, cg)}, ${Math.min(255, cb)}, 0.94)`,
        "important"
      );
    }
  }

  function getEditorHtml() {
    return richEditor ? richEditor.getHTML() : "";
  }

  function setEditorHtml(html) {
    if (!richEditor) return;
    const api = window.MedPromptRichEditor;
    const converted =
      api && typeof api.markdownToEditorHtml === "function"
        ? api.markdownToEditorHtml(html)
        : html || "<p><br></p>";
    richEditor.setHTML(converted);
  }

  function splitPages(content) {
    const api = window.MedPromptRichEditor;
    if (api && typeof api.splitHtmlPages === "function") {
      return api.splitHtmlPages(content);
    }
    const parts = String(content || "")
      .split(/\n[ \t]*---+[ \t]*\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    return parts.length ? parts : [""];
  }

  function renderPromptHtml(pageHtml) {
    const raw = String(pageHtml || "");
    if (/<[a-z][\s\S]*>/i.test(raw)) return raw;
    const api = window.MedPromptMarkdown;
    if (api && typeof api.renderMarkdown === "function") {
      return api.renderMarkdown(raw);
    }
    return raw
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "<br />");
  }

  function loadHotkeys() {
    try {
      const raw = localStorage.getItem(HOTKEYS_KEY);
      if (!raw) return { ...DEFAULT_HOTKEYS };
      const parsed = JSON.parse(raw);
      const out = {};
      for (const d of HOTKEY_DEFS) {
        out[d.action] = Object.prototype.hasOwnProperty.call(parsed, d.action)
          ? String(parsed[d.action] || "")
          : DEFAULT_HOTKEYS[d.action];
      }
      return out;
    } catch {
      return { ...DEFAULT_HOTKEYS };
    }
  }

  function saveHotkeys(map) {
    localStorage.setItem(HOTKEYS_KEY, JSON.stringify(map));
  }

  function hotkeysToBindings(map) {
    return HOTKEY_DEFS.map((d) => ({
      action: d.action,
      shortcut: (map[d.action] || "").trim(),
    }));
  }

  function eventToShortcut(e) {
    if (MOD_CODES.has(e.code)) return null;
    const parts = [];
    if (e.ctrlKey) parts.push("Control");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    if (e.metaKey) parts.push("Super");
    if (!parts.length) return null;
    // 优先可读符号，解析库两者都支持
    const pretty = {
      BracketLeft: "[",
      BracketRight: "]",
      Equal: "=",
      Minus: "-",
      Space: "Space",
    };
    parts.push(pretty[e.code] || e.code.replace(/^Key/, "").replace(/^Digit/, "") || e.code);
    return parts.join("+");
  }

  function setHotkeyStatus(msg, kind) {
    const el = $("hotkey-status");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("ok", "err");
    if (kind) el.classList.add(kind);
  }

  function renderHotkeyGrid(map) {
    const grid = $("hotkey-grid");
    if (!grid) return;
    grid.innerHTML = "";
    for (const def of HOTKEY_DEFS) {
      const row = document.createElement("label");
      row.className = "hotkey-row";
      const span = document.createElement("span");
      span.textContent = def.label;
      const input = document.createElement("input");
      input.type = "text";
      input.readOnly = true;
      input.dataset.action = def.action;
      input.value = map[def.action] || "";
      input.placeholder = "空=不绑定";
      input.title = "点击后按下新组合键（至少修饰键+主键）；Delete 清空";
      input.addEventListener("focus", () => {
        input.classList.add("recording");
        input.value = "按下组合键…";
        setHotkeyStatus("正在录制：修饰键 + 主键；Delete 清空", null);
      });
      input.addEventListener("blur", () => {
        input.classList.remove("recording");
        const current = loadHotkeys();
        input.value = current[def.action] || "";
      });
      input.addEventListener("keydown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
          input.blur();
          return;
        }
        if (e.key === "Delete" || e.key === "Backspace") {
          const next = loadHotkeys();
          next[def.action] = "";
          saveHotkeys(next);
          input.value = "";
          input.classList.remove("recording");
          input.blur();
          setHotkeyStatus(`「${def.label}」已清空，请点「应用快捷键」`, "ok");
          return;
        }
        const sc = eventToShortcut(e);
        if (!sc) {
          setHotkeyStatus("需要至少一个修饰键（Ctrl / Alt / Shift）+ 主键", "err");
          return;
        }
        const next = loadHotkeys();
        next[def.action] = sc;
        saveHotkeys(next);
        input.value = sc;
        input.classList.remove("recording");
        input.blur();
        setHotkeyStatus(`已记录「${def.label}」= ${sc}，请点「应用快捷键」`, "ok");
      });
      row.append(span, input);
      grid.appendChild(row);
    }
  }

  function collectHotkeysFromUi() {
    const map = {};
    for (const d of HOTKEY_DEFS) map[d.action] = "";
    const grid = $("hotkey-grid");
    if (!grid) return map;
    for (const input of grid.querySelectorAll("input[data-action]")) {
      const action = input.dataset.action;
      let val = (input.value || "").trim();
      if (val === "按下组合键…") val = loadHotkeys()[action] || "";
      if (action) map[action] = val;
    }
    return map;
  }

  function applyHotkeysToNative(map) {
    const bindings = hotkeysToBindings(map);
    return invoke("apply_hotkeys", { bindings }).then((result) => {
      const next = { ...DEFAULT_HOTKEYS };
      for (const d of HOTKEY_DEFS) next[d.action] = "";
      const list = (result && result.bindings) || [];
      for (const b of list) {
        if (b && b.action) next[b.action] = b.shortcut || "";
      }
      saveHotkeys(next);
      renderHotkeyGrid(next);
      const cleared = (result && result.cleared) || [];
      if (cleared.length) {
        const labels = cleared
          .map((a) => (HOTKEY_DEFS.find((d) => d.action === a) || {}).label || a)
          .join("、");
        setHotkeyStatus(`冲突项已置空：${labels}；其余快捷键已保存`, "ok");
      } else {
        setHotkeyStatus("快捷键已保存", "ok");
      }
      return next;
    });
  }

  function loadScripts() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      scripts = raw ? JSON.parse(raw) : [];
    } catch {
      scripts = [];
    }
    if (!Array.isArray(scripts) || scripts.length === 0) {
      scripts = [
        {
          id: uid(),
          title: "示例：PPT 汇报稿",
          content:
            "<h2>第1页</h2><p>大家好，今天用提词板演示 <strong>分页</strong> 与浮窗提词。</p><p>先用一页开场，说明主题与结构。</p><hr data-page-break=\"1\" class=\"mp-page-break\" /><h2>第2页</h2><p>第二页放要点列表：</p><ul><li>全局快捷键翻页</li><li>可调底色与字号</li><li>可选跟随放映</li></ul><hr data-page-break=\"1\" class=\"mp-page-break\" /><h2>第3页</h2><p>结束页：感谢聆听，欢迎提问。</p>",
          updatedAt: Date.now(),
        },
      ];
      saveScripts();
    }
  }

  function saveScripts() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(scripts));
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return;
      const s = JSON.parse(raw);
      // 旧版默认大字号会挡 PPT：首次启用紧凑浮窗时压到 18
      let fontSize = s.fontSize ?? 18;
      if (s.compact === undefined && fontSize > 28) fontSize = 18;
      els.fontSize.value = fontSize;
      els.speed.value = s.speed ?? 36;
      els.lineHeight.value = s.lineHeight ?? 160;
      els.bgOpacity.value = s.bgOpacity ?? 88;
      els.textColor.value = s.textColor ?? "#143445";
      els.bgColor.value = s.bgColor ?? "#F4FAFC";
      els.hideCapture.checked = s.hideFromCapture !== false;
      els.compact.checked = s.compact !== false;
      els.frosted.checked = s.frosted !== false;
      els.noBg.checked = s.noBg === true;
      els.showGuide.checked = s.showGuide ?? true;
      els.loopPlay.checked = s.loopPlay ?? false;
      els.listPlay.checked = s.listPlay ?? false;
      els.mirrorX.checked = s.mirrorX ?? false;
      els.smartPause.checked = s.smartPause ?? false;
      if (els.followMode) els.followMode.value = s.followMode || "auto";
      // 旧设置默认 88%+磨砂几乎看不出透明；首次启用跟页功能时压到可透出 PPT 的浓度
      if (s.followMode === undefined && (s.bgOpacity ?? 88) > 50) {
        els.bgOpacity.value = 35;
        if (els.frosted) els.frosted.checked = false;
      }
    } catch {
      /* ignore */
    }
    syncSettingLabels();
  }

  function collectSettings() {
    return {
      fontSize: Number(els.fontSize.value),
      speed: Number(els.speed.value),
      lineHeight: Number(els.lineHeight.value),
      bgOpacity: Number(els.bgOpacity.value),
      textColor: els.textColor.value,
      bgColor: els.bgColor.value,
      hideFromCapture: els.hideCapture.checked,
      compact: els.compact.checked,
      frosted: els.frosted.checked,
      noBg: els.noBg.checked,
      showGuide: els.showGuide.checked,
      loopPlay: els.loopPlay.checked,
      listPlay: els.listPlay.checked,
      mirrorX: els.mirrorX.checked,
      smartPause: els.smartPause.checked,
      followMode: (els.followMode && els.followMode.value) || "auto",
    };
  }

  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(collectSettings()));
  }

  function syncSettingLabels() {
    els.fontSizeVal.textContent = els.fontSize.value;
    els.speedVal.textContent = els.speed.value;
    els.lineHeightVal.textContent = (Number(els.lineHeight.value) / 100).toFixed(1);
    els.bgOpacityVal.textContent = `${els.bgOpacity.value}%`;
  }

  function applyCaptureProtection(enabled) {
    return invoke("set_capture_protection", { enabled: !!enabled }).catch(console.warn);
  }

  function renderList() {
    if (!els.list) return;
    els.list.innerHTML = "";
    for (const s of scripts) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `script-item${s.id === activeId ? " active" : ""}`;
      const title = document.createElement("span");
      let pageCount = 1;
      try {
        pageCount = splitPages(s.content).length;
      } catch {
        pageCount = 1;
      }
      title.textContent = `${s.title || "未命名"}（${pageCount}页）`;
      const del = document.createElement("button");
      del.type = "button";
      del.className = "del";
      del.title = "删除";
      del.textContent = "×";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        deleteScript(s.id);
      });
      btn.append(title, del);
      btn.addEventListener("click", () => selectScript(s.id));
      li.appendChild(btn);
      els.list.appendChild(li);
    }
  }

  function buildOutlineFromEditor() {
    if (!richEditor || !richEditor.surface) return [];
    const nodes = [...richEditor.surface.querySelectorAll("h1, h2, h3")];
    return nodes.map((el, i) => {
      const id = el.id || `outline-h-${i}`;
      if (!el.id) el.id = id;
      return {
        id,
        text: (el.textContent || "").trim() || "（空标题）",
        level: Number(el.tagName.substring(1)),
      };
    });
  }

  function renderOutline() {
    const list = $("outline-list");
    const empty = $("outline-empty");
    if (!list) return;
    const items = buildOutlineFromEditor();
    list.innerHTML = "";
    if (!items.length) {
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    for (const h of items) {
      const a = document.createElement("a");
      a.href = "#";
      a.className = `l${h.level}`;
      a.textContent = h.text;
      a.title = h.text;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        if (!richEditor || !richEditor.surface) return;
        const target = richEditor.surface.querySelector(`#${CSS.escape(h.id)}`);
        if (!target) return;
        target.scrollIntoView({ block: "start", behavior: "smooth" });
        list.querySelectorAll("a.is-active").forEach((x) => x.classList.remove("is-active"));
        a.classList.add("is-active");
      });
      list.appendChild(a);
    }
  }

  function selectScript(id) {
    const s = scripts.find((x) => x.id === id);
    if (!s) return;
    activeId = id;
    els.title.value = s.title;
    setEditorHtml(s.content || "");
    renderList();
    renderOutline();
  }

  function persistActive() {
    const s = scripts.find((x) => x.id === activeId);
    if (!s) return;
    s.title = els.title.value.trim() || "未命名";
    s.content = getEditorHtml();
    s.updatedAt = Date.now();
    if (!Array.isArray(s.pageHashes)) s.pageHashes = [];
    saveScripts();
    renderList();
    renderOutline();
  }

  function createScript() {
    persistActive();
    const s = {
      id: uid(),
      title: "新词条",
      content: "<p><br></p>",
      pageHashes: [],
      updatedAt: Date.now(),
    };
    scripts.unshift(s);
    saveScripts();
    selectScript(s.id);
    els.title.focus();
    els.title.select();
  }

  function deleteScript(id) {
    if (scripts.length <= 1) {
      alert("至少保留一条词条");
      return;
    }
    scripts = scripts.filter((x) => x.id !== id);
    saveScripts();
    if (activeId === id) selectScript(scripts[0].id);
    else renderList();
  }

  function paintPrompt() {
    els.promptScroller.style.transform = `translate3d(0, ${-offset}px, 0)`;
  }

  function maxScroll() {
    const stage = els.promptCard;
    return Math.max(0, els.promptContent.scrollHeight - stage.clientHeight * 0.55);
  }

  function updatePageLabel() {
    if (!els.promptPage) return;
    let label = `${pageIndex + 1}/${pages.length || 1}`;
    if (lastPptIndex != null) label += ` · PPT ${lastPptIndex}`;
    els.promptPage.textContent = label;
  }

  function markManualPageChange() {
    followIgnoreUntil = Date.now() + 2000;
  }

  function showPage(index, opts) {
    if (!pages.length) return;
    const fromFollow = opts && opts.fromFollow;
    if (!fromFollow) markManualPageChange();
    pageIndex = Math.max(0, Math.min(pages.length - 1, index));
    els.promptContent.innerHTML = renderPromptHtml(pages[pageIndex]);
    if (window.MedPromptMath && window.MedPromptMath.renderMathIn) {
      window.MedPromptMath.renderMathIn(els.promptContent);
    }
    offset = 0;
    paintPrompt();
    updatePageLabel();
    setPlaying(false);
  }

  function nextPage() {
    if (!launch) return;
    if (pageIndex < pages.length - 1) {
      showPage(pageIndex + 1);
      return;
    }
    if (launch.listPlay) {
      goNextScript();
      return;
    }
    if (launch.loopPlay) showPage(0);
  }

  function prevPage() {
    if (!launch) return;
    if (pageIndex > 0) showPage(pageIndex - 1);
    else if (launch.loopPlay) showPage(pages.length - 1);
  }

  function activePageHashes() {
    const s = scripts.find((x) => x.id === activeId);
    const hashes = (s && Array.isArray(s.pageHashes) && s.pageHashes) || [];
    const out = [];
    for (let i = 0; i < pages.length; i++) out.push(hashes[i] || "");
    return out;
  }

  function startFollowIfNeeded() {
    const mode = (els.followMode && els.followMode.value) || "off";
    if (mode === "off") {
      invoke("stop_slide_follow").catch(() => {});
      return;
    }
    invoke("start_slide_follow", {
      opts: { mode, pageHashes: activePageHashes() },
    }).catch(console.warn);
  }

  function stopFollow() {
    lastPptIndex = null;
    invoke("stop_slide_follow").catch(() => {});
  }

  async function bindCurrentPageHash() {
    persistActive();
    const pageList = splitPages(getEditorHtml());
    if (!pageList.length) {
      alert("请先填写提词内容");
      return;
    }
    let idx = pageIndex;
    if (els.overlay.hidden) {
      const raw = window.prompt(
        `绑定当前屏幕到第几页？（1–${pageList.length}）`,
        String(Math.min(pageIndex, pageList.length - 1) + 1)
      );
      if (raw == null) return;
      const n = parseInt(String(raw).trim(), 10);
      if (!Number.isFinite(n) || n < 1 || n > pageList.length) {
        alert("页码无效");
        return;
      }
      idx = n - 1;
    } else {
      idx = Math.min(pageIndex, pageList.length - 1);
    }
    try {
      const hash = await invoke("capture_screen_ahash");
      const s = scripts.find((x) => x.id === activeId);
      if (!s) return;
      if (!Array.isArray(s.pageHashes)) s.pageHashes = [];
      while (s.pageHashes.length < pageList.length) s.pageHashes.push("");
      s.pageHashes[idx] = hash;
      s.updatedAt = Date.now();
      saveScripts();
      const msg = `已绑定第 ${idx + 1} 页屏幕特征`;
      if (!els.overlay.hidden && els.promptStatus) {
        els.promptStatus.hidden = false;
        els.promptStatus.textContent = msg;
        setTimeout(() => {
          if (els.promptStatus) els.promptStatus.hidden = true;
        }, 1600);
      } else {
        alert(msg);
      }
      if (!els.overlay.hidden) startFollowIfNeeded();
    } catch (err) {
      console.warn(err);
      alert("绑定失败：" + (err && err.toString ? err.toString() : err));
    }
  }

  function onFollowSlide(payload) {
    if (!launch || els.overlay.hidden) return;
    if (Date.now() < followIgnoreUntil) return;
    const idx = Number(payload && payload.index);
    if (!Number.isFinite(idx)) return;
    if (payload.pptIndex != null) lastPptIndex = Number(payload.pptIndex);
    if (idx === pageIndex) {
      updatePageLabel();
      return;
    }
    if (idx < 0 || idx >= pages.length) return;
    showPage(idx, { fromFollow: true });
    if (els.promptStatus) {
      els.promptStatus.hidden = false;
      els.promptStatus.textContent =
        payload.source === "ppt" ? "跟随 PPT" : "识图跟页";
      setTimeout(() => {
        if (els.promptStatus && !playing) els.promptStatus.hidden = true;
      }, 900);
    }
  }

  function goNextScript() {
    persistActive();
    const idx = scripts.findIndex((s) => s.id === activeId);
    const next = scripts[(idx + 1) % scripts.length];
    selectScript(next.id);
    openPrompt(true);
  }

  function setPlaying(next) {
    playing = !!next;
    if (els.promptStatus) {
      els.promptStatus.hidden = !playing;
      els.promptStatus.textContent = playing ? "播放中" : "暂停";
    }
    if (playing) {
      lastTs = performance.now();
      if (!raf) raf = requestAnimationFrame(tick);
      if (launch && launch.smartPause) startMic();
    }
  }

  function tick(ts) {
    raf = 0;
    if (!playing || !launch) return;
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;

    let allow = true;
    if (launch.smartPause && voiceOpen) allow = voiceLevel > 0.04;

    if (allow) {
      offset += speed * dt * 6;
      const max = maxScroll();
      if (offset >= max) {
        if (pageIndex < pages.length - 1 || launch.listPlay) {
          nextPage();
        } else if (launch.loopPlay) {
          offset = 0;
          paintPrompt();
        } else {
          offset = max;
          setPlaying(false);
        }
      } else {
        paintPrompt();
      }
    }
    if (playing) raf = requestAnimationFrame(tick);
  }

  function nudgeScroll(delta) {
    offset = Math.max(0, Math.min(maxScroll(), offset + delta));
    paintPrompt();
  }

  function startMic() {
    if (!launch || !launch.smartPause || voiceOpen) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      launch.smartPause = false;
      return;
    }
    navigator.mediaDevices
      .getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      })
      .then((stream) => {
        micStream = stream;
        audioCtx = new AudioContext();
        const src = audioCtx.createMediaStreamSource(micStream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        voiceOpen = true;
        const data = new Uint8Array(analyser.frequencyBinCount);
        const sample = () => {
          if (!voiceOpen || !analyser) return;
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            const v = (data[i] - 128) / 128;
            sum += v * v;
          }
          voiceLevel = Math.sqrt(sum / data.length);
          requestAnimationFrame(sample);
        };
        sample();
      })
      .catch(() => {
        if (launch) launch.smartPause = false;
      });
  }

  function stopMic() {
    voiceOpen = false;
    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    analyser = null;
  }

  function adjustFont(delta) {
    const next = Math.max(12, Math.min(72, Number(els.fontSize.value) + delta));
    els.fontSize.value = String(next);
    syncSettingLabels();
    saveSettings();
    if (launch) {
      launch.fontSize = next;
      els.promptContent.style.fontSize = `${next}px`;
    }
  }

  function closePrompt() {
    playing = false;
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    stopMic();
    stopFollow();
    els.overlay.hidden = true;
    els.overlay.classList.remove("clear-bg", "frosted", "mirror-x", "mirror-y");
    document.documentElement.classList.remove(
      "is-prompting",
      "prompting-clear",
      "prompting-compact"
    );
    document.documentElement.style.removeProperty("background");
    document.body.style.removeProperty("background");
    const shell = document.querySelector(".app-shell");
    if (shell) shell.style.removeProperty("background");
    launch = null;
    invoke("leave_compact_mode")
      .catch(() => {})
      .finally(() => {
        invoke("set_prompting_chrome", { enabled: false }).catch(() => {
          invoke("set_main_always_on_top", { enabled: false }).catch(() => {});
        });
      });
  }

  function togglePrompt() {
    if (els.overlay.hidden) openPrompt();
    else closePrompt();
  }

  function openPrompt(keepPage) {
    persistActive();
    saveSettings();
    const s = collectSettings();
    const content = getEditorHtml().replace(/<p><br><\/p>/gi, "").trim();
    if (!content) {
      alert("请先填写提词内容");
      return;
    }

    const clearBg = !!s.noBg;
    const frosted = !clearBg && !!s.frosted;
    const compact = !!s.compact;
    pages = splitPages(getEditorHtml());
    if (!keepPage) pageIndex = 0;
    pageIndex = Math.min(pageIndex, pages.length - 1);

    const opacity01 = clearBg ? 0 : Math.max(0, Math.min(1, s.bgOpacity / 100));

    launch = {
      title: els.title.value.trim() || "未命名",
      fontSize: s.fontSize,
      textColor: s.textColor,
      bgColor: s.bgColor,
      bgOpacity: opacity01,
      noBg: clearBg,
      frosted,
      compact,
      speed: s.speed,
      lineHeight: s.lineHeight / 100,
      mirrorX: s.mirrorX,
      loopPlay: s.loopPlay,
      listPlay: s.listPlay,
      showGuide: s.showGuide,
      hideFromCapture: s.hideFromCapture,
      smartPause: s.smartPause,
      followMode: s.followMode || "auto",
    };

    document.documentElement.classList.add("is-prompting");
    document.documentElement.classList.toggle("prompting-compact", compact);
    applyPromptAppearance();

    speed = launch.speed;
    lastPptIndex = null;
    showPage(pageIndex, { fromFollow: true });

    els.overlay.hidden = false;
    applyCaptureProtection(launch.hideFromCapture);
    startFollowIfNeeded();

    // 两种模式都用可拖可缩放浮窗；非紧凑用更大默认尺寸，避免全屏透明吞掉点击
    const floatOpts = compact
      ? { width: 420, height: 240, anchor: "bottom-right" }
      : { width: 760, height: 480, anchor: "bottom-right" };

    invoke("set_prompting_chrome", { enabled: true })
      .catch(console.warn)
      .then(() =>
        invoke("enter_compact_mode", {
          opts: floatOpts,
        })
      )
      .catch((err) => {
        console.warn(err);
        invoke("set_main_always_on_top", { enabled: true }).catch(() => {});
      });
  }

  function handleHotkey(action) {
    switch (action) {
      case "prev":
        if (els.overlay.hidden) return;
        prevPage();
        break;
      case "next":
        if (els.overlay.hidden) return;
        nextPage();
        break;
      case "playPause":
        if (els.overlay.hidden) openPrompt();
        else setPlaying(!playing);
        break;
      case "reset":
        if (els.overlay.hidden) return;
        offset = 0;
        paintPrompt();
        break;
      case "toggle":
        togglePrompt();
        break;
      case "rewind":
        if (els.overlay.hidden) return;
        nudgeScroll(-80);
        break;
      case "forward":
        if (els.overlay.hidden) return;
        nudgeScroll(80);
        break;
      case "speedUp":
        if (els.overlay.hidden) return;
        speed = Math.min(160, speed + 6);
        break;
      case "speedDown":
        if (els.overlay.hidden) return;
        speed = Math.max(8, speed - 6);
        break;
      case "fontUp":
        if (els.overlay.hidden) return;
        adjustFont(2);
        break;
      case "fontDown":
        if (els.overlay.hidden) return;
        adjustFont(-2);
        break;
      default:
        break;
    }
  }

  function bind() {
    $("btn-new").addEventListener("click", createScript);
    $("btn-save").addEventListener("click", () => {
      persistActive();
      saveSettings();
    });
    $("btn-start").addEventListener("click", () => openPrompt(false));

    const settingsModal = $("settings-modal");
    function setSettingsTab(tab) {
      const name = tab === "hotkeys" ? "hotkeys" : "prompt";
      document.querySelectorAll("[data-settings-tab]").forEach((btn) => {
        btn.classList.toggle("is-active", btn.getAttribute("data-settings-tab") === name);
      });
      document.querySelectorAll("[data-settings-pane]").forEach((pane) => {
        pane.hidden = pane.getAttribute("data-settings-pane") !== name;
      });
    }
    function openSettings(tab) {
      renderHotkeyGrid(loadHotkeys());
      setSettingsTab(tab || "prompt");
      if (settingsModal) settingsModal.hidden = false;
    }
    function closeSettings() {
      if (settingsModal) settingsModal.hidden = true;
      saveSettings();
    }
    $("btn-settings").addEventListener("click", () => openSettings("prompt"));
    $("btn-settings-close").addEventListener("click", closeSettings);
    document.querySelectorAll("[data-settings-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setSettingsTab(btn.getAttribute("data-settings-tab"));
        if (btn.getAttribute("data-settings-tab") === "hotkeys") {
          renderHotkeyGrid(loadHotkeys());
        }
      });
    });
    if (settingsModal) {
      settingsModal.addEventListener("click", (e) => {
        if (e.target === settingsModal) closeSettings();
      });
    }
    $("btn-hotkey-apply").addEventListener("click", () => {
      const map = collectHotkeysFromUi();
      applyHotkeysToNative(map).catch(console.warn);
    });
    $("btn-hotkey-reset").addEventListener("click", () => {
      applyHotkeysToNative({ ...DEFAULT_HOTKEYS }).catch(console.warn);
    });
    $("prompt-close").addEventListener("click", closePrompt);
    const promptSettingsBtn = $("prompt-settings");
    if (promptSettingsBtn) {
      promptSettingsBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openSettings("prompt");
      });
    }
    const bindBtn = $("btn-bind-page-hash");
    if (bindBtn) bindBtn.addEventListener("click", () => bindCurrentPageHash());
    if (els.followMode) {
      els.followMode.addEventListener("change", () => {
        saveSettings();
        if (!els.overlay.hidden) startFollowIfNeeded();
      });
    }

    els.compact.addEventListener("change", saveSettings);

    els.hideCapture.addEventListener("change", () => {
      saveSettings();
      applyCaptureProtection(els.hideCapture.checked);
    });

    els.noBg.addEventListener("change", () => {
      if (els.noBg.checked) {
        els.frosted.checked = false;
        els.bgOpacity.value = 0;
        syncSettingLabels();
      }
      saveSettings();
      if (launch) applyPromptAppearance();
    });

    els.frosted.addEventListener("change", () => {
      if (els.frosted.checked) {
        els.noBg.checked = false;
        if (Number(els.bgOpacity.value) < 50) els.bgOpacity.value = 78;
        syncSettingLabels();
      }
      saveSettings();
      if (launch) applyPromptAppearance();
    });

    for (const el of [
      els.fontSize,
      els.speed,
      els.lineHeight,
      els.bgOpacity,
      els.textColor,
      els.bgColor,
      els.showGuide,
      els.loopPlay,
      els.listPlay,
      els.mirrorX,
      els.smartPause,
    ]) {
      el.addEventListener("input", () => {
        if (el === els.bgOpacity && Number(els.bgOpacity.value) > 0) {
          els.noBg.checked = false;
        }
        syncSettingLabels();
        saveSettings();
        if (launch) applyPromptAppearance();
      });
      el.addEventListener("change", () => {
        saveSettings();
        if (launch) applyPromptAppearance();
      });
    }

    els.title.addEventListener("change", persistActive);

    window.addEventListener("keydown", (e) => {
      if (els.overlay.hidden) return;
      if (
        e.target &&
        (e.target.tagName === "TEXTAREA" ||
          e.target.tagName === "INPUT" ||
          e.target.isContentEditable)
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        setPlaying(!playing);
      } else if (e.key === "Escape") {
        closePrompt();
      } else if (e.key === "PageDown" || (e.key === "ArrowRight" && e.altKey)) {
        e.preventDefault();
        nextPage();
      } else if (e.key === "PageUp" || (e.key === "ArrowLeft" && e.altKey)) {
        e.preventDefault();
        prevPage();
      } else if (e.key === "ArrowUp") {
        speed = Math.min(160, speed + 6);
      } else if (e.key === "ArrowDown") {
        speed = Math.max(8, speed - 6);
      } else if (e.key === "r" || e.key === "R") {
        offset = 0;
        paintPrompt();
      }
    });

    listen("medprompt-hotkey", (event) => {
      handleHotkey(event.payload);
    }).catch(console.warn);

    listen("medprompt-follow-slide", (event) => {
      onFollowSlide(event.payload || {});
    }).catch(console.warn);
  }

  function boot() {
    document.documentElement.classList.remove(
      "is-prompting",
      "prompting-clear",
      "prompting-compact"
    );
    loadScripts();
    loadSettings();

    const api = window.MedPromptRichEditor;
    if (!api || typeof api.createRichEditor !== "function") {
      console.error("Rich editor failed to load");
    } else {
      let persistTimer = 0;
      try {
        let outlineTimer = 0;
        richEditor = api.createRichEditor({
          el: "rich-editor-root",
          toolsParent: "editor-toolbar-host",
          placeholder: "开始编写提词内容…",
          onChange() {
            window.clearTimeout(persistTimer);
            persistTimer = window.setTimeout(() => persistActive(), 350);
            window.clearTimeout(outlineTimer);
            outlineTimer = window.setTimeout(() => renderOutline(), 200);
          },
        });
      } catch (err) {
        console.error(err);
      }
    }

    const hotkeys = loadHotkeys();
    renderHotkeyGrid(hotkeys);
    if (scripts.length) selectScript(scripts[0].id);
    else renderList();
    bind();
    applyCaptureProtection(els.hideCapture.checked);
    applyHotkeysToNative(hotkeys).catch(console.warn);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
