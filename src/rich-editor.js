/**
 * TipTap-style WYSIWYG for MedPrompt (aligned with NEU-zhiyuxue/blog admin editor).
 * contenteditable + toolbar; stores HTML; protected page-break widgets + KaTeX math.
 */
(function (global) {
  function pageBreakHtml(label) {
    const text = label || "分页";
    return (
      `<div class="mp-page-break" data-page-break="1" contenteditable="false" data-label="${text}">` +
      `<span class="mp-page-break-line"></span>` +
      `<span class="mp-page-break-label">${text}</span>` +
      `<span class="mp-page-break-line"></span>` +
      `</div>`
    );
  }

  function svg(paths) {
    return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  }

  function isPageBreak(node) {
    return (
      node &&
      node.nodeType === 1 &&
      (node.hasAttribute("data-page-break") || node.classList.contains("mp-page-break"))
    );
  }

  function createRichEditor(opts) {
    let mount = opts.el;
    if (typeof mount === "string") {
      mount =
        document.getElementById(mount) ||
        document.querySelector(mount.startsWith("#") || mount.startsWith(".") ? mount : `#${mount}`);
    }
    if (!mount) throw new Error("rich-editor mount missing");

    mount.innerHTML = "";
    mount.classList.add("rich-editor");

    const tools = document.createElement("div");
    tools.className = "editor-tools";

    const surface = document.createElement("div");
    surface.className = "rich-surface";
    surface.contentEditable = "true";
    surface.spellcheck = false;
    surface.setAttribute("role", "textbox");
    surface.setAttribute("aria-multiline", "true");

    const status = document.createElement("div");
    status.className = "rich-status";
    status.innerHTML = `<span class="page-count-label" data-page-count>1 页</span>`;

    // 工具栏挂到独立宿主，避免跟正文一起滚动
    let toolsParent = opts.toolsParent;
    if (typeof toolsParent === "string") {
      toolsParent =
        document.getElementById(toolsParent) ||
        document.querySelector(
          toolsParent.startsWith("#") || toolsParent.startsWith(".")
            ? toolsParent
            : `#${toolsParent}`
        );
    }
    if (toolsParent) {
      toolsParent.innerHTML = "";
      toolsParent.appendChild(tools);
      mount.append(surface, status);
    } else {
      mount.append(tools, surface, status);
    }

    let onChange = typeof opts.onChange === "function" ? opts.onChange : () => {};
    let suppress = false;

    function focus() {
      surface.focus();
    }

    function getHTML() {
      return surface.innerHTML;
    }

    function refreshMath() {
      if (global.MedPromptMath && global.MedPromptMath.renderMathIn) {
        global.MedPromptMath.renderMathIn(surface);
      }
    }

    function setHTML(html) {
      suppress = true;
      surface.innerHTML = html && String(html).trim() ? html : "<p><br></p>";
      migrateLegacyBreaks();
      renumberPageBreaks();
      refreshMath();
      updatePageCount();
      suppress = false;
    }

    function exec(cmd, value) {
      focus();
      try {
        document.execCommand(cmd, false, value);
      } catch {
        /* ignore */
      }
      bump();
    }

    function query(cmd) {
      try {
        return document.queryCommandState(cmd);
      } catch {
        return false;
      }
    }

    function bump() {
      if (suppress) return;
      migrateLegacyBreaks();
      renumberPageBreaks();
      updatePageCount();
      syncActive();
      onChange(getHTML());
    }

    function updatePageCount() {
      const el = status.querySelector("[data-page-count]");
      if (!el) return;
      const n = Math.max(1, surface.querySelectorAll("[data-page-break]").length + 1);
      el.textContent = `${n} 页`;
    }

    function migrateLegacyBreaks() {
      surface.querySelectorAll("hr[data-page-break], hr.mp-page-break").forEach((hr) => {
        const label = hr.getAttribute("data-label") || "分页";
        const div = document.createElement("div");
        div.innerHTML = pageBreakHtml(label);
        hr.replaceWith(div.firstChild);
      });
    }

    function renumberPageBreaks() {
      const breaks = surface.querySelectorAll("[data-page-break]");
      breaks.forEach((el, i) => {
        const label = `第 ${i + 2} 页`;
        el.setAttribute("data-label", label);
        const tag = el.querySelector(".mp-page-break-label");
        if (tag) tag.textContent = label;
        el.contentEditable = "false";
      });
    }

    function insertHTML(html) {
      focus();
      try {
        document.execCommand("insertHTML", false, html);
      } catch {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return;
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const tmp = document.createElement("div");
        tmp.innerHTML = html;
        const frag = document.createDocumentFragment();
        let node;
        while ((node = tmp.firstChild)) frag.appendChild(node);
        range.insertNode(frag);
      }
      bump();
    }

    /** 与「清除格式」一致的干净段落（继承 .rich-surface 默认字体） */
    function makeCleanParagraph() {
      const p = document.createElement("p");
      p.appendChild(document.createElement("br"));
      return p;
    }

    function resetDefaultTypingStyle() {
      try {
        document.execCommand("styleWithCSS", false, false);
        document.execCommand("removeFormat", false, false);
        document.execCommand("formatBlock", false, "p");
        // 清掉 WebView 可能残留的 fontName / fontSize
        document.execCommand("fontName", false, "inherit");
        document.execCommand("fontSize", false, "3"); // 默认档，再靠 CSS 统一字号
      } catch {
        /* ignore */
      }
    }

    function focusNodeStart(el) {
      const sel = window.getSelection();
      if (!sel || !el) return;
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    }

    /** Insert page break between blocks: end current block → break → clean paragraph. */
    function insertPageBreak() {
      focus();
      resetDefaultTypingStyle();
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const range = sel.getRangeAt(0);
        let block = range.startContainer;
        if (block.nodeType === 3) block = block.parentElement;
        while (block && block !== surface && block.parentElement !== surface) {
          block = block.parentElement;
        }
        if (block && block !== surface && block.parentElement === surface) {
          const br = document.createElement("div");
          br.innerHTML = pageBreakHtml("分页");
          const breakEl = br.firstChild;
          const p = makeCleanParagraph();
          if (block.nextSibling) {
            surface.insertBefore(breakEl, block.nextSibling);
            surface.insertBefore(p, breakEl.nextSibling);
          } else {
            surface.appendChild(breakEl);
            surface.appendChild(p);
          }
          focusNodeStart(p);
          resetDefaultTypingStyle();
          bump();
          return;
        }
      }
      const wrap = document.createElement("div");
      wrap.innerHTML = pageBreakHtml("分页");
      const breakEl = wrap.firstChild;
      const p = makeCleanParagraph();
      surface.appendChild(breakEl);
      surface.appendChild(p);
      focusNodeStart(p);
      resetDefaultTypingStyle();
      bump();
    }

    function setBlock(tag) {
      focus();
      if (tag === "p") exec("formatBlock", "p");
      else exec("formatBlock", tag);
    }

    function currentBlock() {
      const sel = window.getSelection();
      if (!sel || !sel.anchorNode) return "p";
      let n = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode;
      while (n && n !== surface) {
        const t = (n.tagName || "").toLowerCase();
        if (t === "h1" || t === "h2" || t === "h3" || t === "p" || t === "blockquote" || t === "pre") {
          return t;
        }
        n = n.parentElement;
      }
      return "p";
    }

    function addLink() {
      const url = window.prompt("链接地址", "https://");
      if (!url || !url.trim()) return;
      exec("createLink", url.trim());
    }

    function insertTable() {
      insertHTML(
        '<table class="mp-table"><thead><tr><th>列1</th><th>列2</th><th>列3</th></tr></thead><tbody><tr><td><br></td><td><br></td><td><br></td></tr><tr><td><br></td><td><br></td><td><br></td></tr></tbody></table><p><br></p>'
      );
    }

    function insertCodeBlock() {
      insertHTML("<pre><code>代码</code></pre><p><br></p>");
    }

    function insertMath(display) {
      const latex = window.prompt(display ? "公式（LaTeX）" : "行内公式（LaTeX）", "");
      if (latex == null || !String(latex).trim()) return;
      const api = global.MedPromptMath;
      const html = api
        ? api.mathHtml(latex, display)
        : `<span class="mp-math mp-math-inline" contenteditable="false" data-latex="${String(latex).replace(/"/g, "&quot;")}" data-display="${display ? "1" : "0"}"></span>`;
      // 零宽字符包住行内公式，避免 contenteditable 基线跳动与光标粘连
      if (display) insertHTML(`<p>${html}</p><p><br></p>`);
      else insertHTML(`\u200B${html}\u200B`);
      refreshMath();
    }

    function pickImage() {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.onchange = () => {
        const file = input.files && input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          insertHTML(`<p><img src="${reader.result}" alt="" /></p>`);
        };
        reader.readAsDataURL(file);
      };
      input.click();
    }

    /** Protect page-break widgets from casual Backspace / Enter. */
    function onKeyDown(e) {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);

      if (e.key === "Enter") {
        // If caret is inside / adjacent to page break, insert clean paragraph after it
        let n = range.startContainer;
        if (n.nodeType === 3) n = n.parentElement;
        const breakEl = n && n.closest ? n.closest("[data-page-break]") : null;
        if (breakEl && surface.contains(breakEl)) {
          e.preventDefault();
          const p = makeCleanParagraph();
          if (breakEl.nextSibling) surface.insertBefore(p, breakEl.nextSibling);
          else surface.appendChild(p);
          focusNodeStart(p);
          resetDefaultTypingStyle();
          bump();
          return;
        }
      }

      if (e.key !== "Backspace" && e.key !== "Delete") return;
      if (!sel.isCollapsed) {
        // block deleting a selection that includes a page break unless Shift held
        const contents = range.cloneContents();
        if (contents.querySelector && contents.querySelector("[data-page-break]") && !e.shiftKey) {
          e.preventDefault();
          return;
        }
        return;
      }

      if (e.key === "Backspace") {
        const node = range.startContainer;
        const offset = range.startOffset;
        // at start of a block right after a page break
        if (node === surface) return;
        let block = node.nodeType === 3 ? node.parentElement : node;
        while (block && block.parentElement !== surface) block = block.parentElement;
        if (block && offset === 0 && (node.nodeType !== 3 || range.startOffset === 0)) {
          const atStart =
            (node.nodeType === 3 && range.startOffset === 0) ||
            (node.nodeType === 1 && range.startOffset === 0);
          if (atStart && isPageBreak(block.previousSibling) && !e.shiftKey) {
            e.preventDefault();
            // move caret to end of previous text block instead of deleting break
            const prev = block.previousSibling.previousSibling;
            if (prev) {
              const r = document.createRange();
              r.selectNodeContents(prev);
              r.collapse(false);
              sel.removeAllRanges();
              sel.addRange(r);
            }
            return;
          }
        }
        // caret immediately after break
        if (isPageBreak(node) || (node.previousSibling && isPageBreak(node.previousSibling))) {
          if (!e.shiftKey) e.preventDefault();
        }
        if (node.nodeType === 1 && range.startOffset > 0) {
          const prev = node.childNodes[range.startOffset - 1];
          if (isPageBreak(prev) && !e.shiftKey) {
            e.preventDefault();
          }
        }
      }

      if (e.key === "Delete") {
        let block = range.startContainer;
        if (block.nodeType === 3) block = block.parentElement;
        while (block && block.parentElement !== surface) block = block.parentElement;
        if (block && isPageBreak(block.nextSibling) && !e.shiftKey) {
          const textLen =
            range.startContainer.nodeType === 3
              ? range.startContainer.textContent.length
              : range.startContainer.childNodes.length;
          if (range.startOffset >= textLen || range.startContainer === block) {
            e.preventDefault();
          }
        }
      }
    }

    // —— toolbar UI ——
    const insertWrap = document.createElement("div");
    insertWrap.className = "insert-wrap";
    const plusBtn = document.createElement("button");
    plusBtn.type = "button";
    plusBtn.className = "tool-plus";
    plusBtn.title = "插入";
    plusBtn.innerHTML = svg('<path d="M12 5v14M5 12h14"/>');
    const insertPop = document.createElement("div");
    insertPop.className = "insert-pop";
    insertPop.hidden = true;

    const insertItems = [
      ["分页", () => insertPageBreak()],
      ["图片", () => pickImage()],
      ["表格", () => insertTable()],
      ["代码块", () => insertCodeBlock()],
      ["行内代码", () => insertHTML("<code>code</code>")],
      ["无序列表", () => exec("insertUnorderedList")],
      ["有序列表", () => exec("insertOrderedList")],
      ["公式", () => insertMath(true)],
      ["行内公式", () => insertMath(false)],
      ["引用", () => exec("formatBlock", "blockquote")],
      ["分割线", () => insertHTML("<hr /><p><br></p>")],
      ["链接", () => addLink()],
    ];
    for (const [label, fn] of insertItems) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        insertPop.hidden = true;
        fn();
      });
      insertPop.appendChild(b);
    }
    plusBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      insertPop.hidden = !insertPop.hidden;
    });
    document.addEventListener("click", () => {
      insertPop.hidden = true;
    });
    insertWrap.append(plusBtn, insertPop);
    tools.appendChild(insertWrap);

    function btn(title, html, onClick, activeCmd) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tool-btn";
      b.title = title;
      b.innerHTML = html;
      if (activeCmd) b.dataset.cmd = activeCmd;
      b.addEventListener("click", (e) => {
        e.preventDefault();
        onClick();
      });
      tools.appendChild(b);
      return b;
    }

    function sep() {
      const s = document.createElement("span");
      s.className = "tool-sep";
      tools.appendChild(s);
    }

    btn("撤销", svg('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 1 1 0 12H9"/>'), () =>
      exec("undo")
    );
    btn("重做", svg('<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 1 0 0 12h5"/>'), () =>
      exec("redo")
    );
    btn(
      "清除格式",
      svg('<path d="m4 7 8 8"/><path d="M14 7 6 15"/><path d="M16 19h5"/><path d="m15 5 5 5"/>'),
      () => {
        focus();
        resetDefaultTypingStyle();
        // 去掉选区内残留的 font / 内联字体样式
        const sel = window.getSelection();
        if (sel && sel.rangeCount && !sel.isCollapsed) {
          const range = sel.getRangeAt(0);
          const frag = range.extractContents();
          frag.querySelectorAll("font, span[style]").forEach((el) => {
            if (el.tagName === "FONT") {
              el.replaceWith(...el.childNodes);
              return;
            }
            el.style.removeProperty("font-family");
            el.style.removeProperty("font-size");
            el.style.removeProperty("font-weight");
            if (!el.getAttribute("style")) el.replaceWith(...el.childNodes);
          });
          range.insertNode(frag);
        }
        bump();
      }
    );
    sep();

    const blockSelect = document.createElement("select");
    blockSelect.className = "tool-select";
    blockSelect.innerHTML =
      '<option value="p">正文</option><option value="h1">标题1</option><option value="h2">标题2</option><option value="h3">标题3</option>';
    blockSelect.addEventListener("change", () => setBlock(blockSelect.value));
    tools.appendChild(blockSelect);
    sep();

    btn("加粗", svg('<path d="M7 5h7a4 4 0 0 1 0 8H7z"/><path d="M7 13h8a4 4 0 0 1 0 8H7z"/>'), () =>
      exec("bold"), "bold");
    btn("斜体", svg('<path d="M15 5H9"/><path d="M19 19H9"/><path d="m14 5-4 14"/>'), () =>
      exec("italic"), "italic");
    btn(
      "删除线",
      svg('<path d="M4 12h16"/><path d="M7 7.5A4 4 0 0 1 16.5 8"/><path d="M16.8 16.5A4 4 0 0 1 8 16"/>'),
      () => exec("strikeThrough"),
      "strikeThrough"
    );
    btn("下划线", svg('<path d="M7 5v6a5 5 0 0 0 10 0V5"/><path d="M5 19h14"/>'), () =>
      exec("underline"), "underline");

    const colorLabel = document.createElement("label");
    colorLabel.className = "tool-btn tool-color";
    colorLabel.title = "文字颜色";
    colorLabel.innerHTML =
      svg('<path d="M6 18 12 4l6 14"/><path d="M8.5 13h7"/>') +
      '<input type="color" value="#143445" />';
    colorLabel.querySelector("input").addEventListener("input", (e) => {
      exec("foreColor", e.target.value);
    });
    tools.appendChild(colorLabel);

    const hlLabel = document.createElement("label");
    hlLabel.className = "tool-btn tool-color";
    hlLabel.title = "高亮色";
    hlLabel.innerHTML =
      svg('<path d="M4 16.5 14 6.5a2 2 0 0 1 3 3L7 19.5H4z"/><path d="M13 8.5 16 11.5"/>') +
      '<input type="color" value="#fff3bf" />';
    hlLabel.querySelector("input").addEventListener("input", (e) => {
      exec("hiliteColor", e.target.value);
    });
    tools.appendChild(hlLabel);
    sep();

    btn("左对齐", svg('<path d="M4 6h16M4 12h10M4 18h14"/>'), () => exec("justifyLeft"));
    btn("居中", svg('<path d="M4 6h16M7 12h10M5 18h14"/>'), () => exec("justifyCenter"));
    btn("右对齐", svg('<path d="M4 6h16M10 12h10M6 18h14"/>'), () => exec("justifyRight"));
    btn("两端对齐", svg('<path d="M4 6h16M4 12h16M4 18h16"/>'), () => exec("justifyFull"));
    sep();

    btn(
      "无序列表",
      svg(
        '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none"/>'
      ),
      () => exec("insertUnorderedList"),
      "insertUnorderedList"
    );
    btn(
      "有序列表",
      svg('<path d="M10 6h10M10 12h10M10 18h10"/><path d="M4 5h2v3H4z"/>'),
      () => exec("insertOrderedList"),
      "insertOrderedList"
    );
    btn("公式", svg('<path d="M7 5h11M7 5c2 4 3 6 5 7-2 1-3 3-5 7h11"/>'), () => insertMath(true));
    btn("行内公式", svg('<path d="M4 12h3M17 12h3M9 7l2.2 10L14 7"/>'), () => insertMath(false));
    btn("行内代码", svg('<path d="m8 8-4 4 4 4M16 8l4 4-4 4"/>'), () => {
      const sel = window.getSelection();
      const text = sel && !sel.isCollapsed ? sel.toString() : "code";
      insertHTML(`<code>${text.replace(/</g, "&lt;")}</code>`);
    });
    sep();
    btn(
      "链接",
      svg(
        '<path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2"/><path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2"/>'
      ),
      () => addLink()
    );
    btn("分页", svg('<path d="M4 7h16M4 12h16M4 17h10"/>'), () => insertPageBreak());

    function syncActive() {
      tools.querySelectorAll(".tool-btn[data-cmd]").forEach((b) => {
        b.classList.toggle("is-active", query(b.dataset.cmd));
      });
      const cur = currentBlock();
      blockSelect.value = cur.startsWith("h") ? cur : "p";
    }

    surface.addEventListener("keydown", onKeyDown);
    surface.addEventListener("input", bump);
    surface.addEventListener("keyup", syncActive);
    surface.addEventListener("mouseup", syncActive);
    // 保留剪切板原样（字号/字体等），不做清洗
    surface.addEventListener("paste", () => setTimeout(bump, 0));
    surface.addEventListener("blur", () => {
      // 失焦时把手工输入的 $...$ / \(...\) 转成 KaTeX
      refreshMath();
    });

    // Double-click page break + Shift to remove
    surface.addEventListener("dblclick", (e) => {
      const br = e.target.closest && e.target.closest("[data-page-break]");
      if (!br || !surface.contains(br)) return;
      if (!e.shiftKey) return;
      br.remove();
      bump();
    });

    if (opts.placeholder) {
      surface.dataset.placeholder = opts.placeholder;
    }

    return {
      getHTML,
      setHTML,
      insertPageBreak,
      focus,
      refreshMath,
      get surface() {
        return surface;
      },
      get tools() {
        return tools;
      },
      destroy() {
        mount.innerHTML = "";
      },
    };
  }

  function splitHtmlPages(html) {
    const raw = String(html || "").trim();
    if (!raw) return [""];

    if (raw.includes("data-page-break") || /<hr\b/i.test(raw)) {
      const wrap = document.createElement("div");
      wrap.innerHTML = raw;
      const pages = [];
      let buf = document.createElement("div");
      const flush = () => {
        const t = buf.innerHTML.trim();
        if (t) pages.push(t);
        buf = document.createElement("div");
      };
      Array.from(wrap.childNodes).forEach((node) => {
        if (isPageBreak(node) || (node.nodeType === 1 && node.tagName === "HR" && node.hasAttribute("data-page-break"))) {
          flush();
        } else {
          buf.appendChild(node.cloneNode(true));
        }
      });
      flush();
      return pages.length ? pages : [""];
    }

    if (/\n[ \t]*---+[ \t]*\n/.test(raw) && !/</.test(raw.slice(0, 80))) {
      const parts = raw
        .split(/\n[ \t]*---+[ \t]*\n/)
        .map((p) => p.trim())
        .filter(Boolean);
      const md = global.MedPromptMarkdown;
      if (md && md.renderMarkdown) {
        return (parts.length ? parts : [""]).map((p) => md.renderMarkdown(p));
      }
      return parts.length ? parts : [""];
    }

    if (!/</.test(raw) || /^#+\s/m.test(raw)) {
      const md = global.MedPromptMarkdown;
      if (md && md.renderMarkdown && !raw.includes("<p") && !raw.includes("<div")) {
        return [md.renderMarkdown(raw)];
      }
    }
    return [raw];
  }

  function markdownToEditorHtml(text) {
    const raw = String(text || "");
    if (!raw.trim()) return "<p><br></p>";
    if (/<(p|div|h[1-3]|ul|ol|table|hr|span)\b/i.test(raw)) return raw;

    const md = global.MedPromptMarkdown;
    const parts = raw.split(/\n[ \t]*---+[ \t]*\n/);
    if (parts.length > 1 && md && md.renderMarkdown) {
      return parts
        .map((p) => md.renderMarkdown(p.trim()) || "<p><br></p>")
        .join(pageBreakHtml("分页"));
    }
    if (md && md.renderMarkdown) return md.renderMarkdown(raw) || "<p><br></p>";
    return `<p>${raw.replace(/</g, "&lt;").replace(/\n/g, "<br>")}</p>`;
  }

  global.MedPromptRichEditor = {
    createRichEditor,
    splitHtmlPages,
    markdownToEditorHtml,
    pageBreakHtml,
  };
})(typeof window !== "undefined" ? window : globalThis);
