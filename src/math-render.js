/** KaTeX helpers for editor + teleprompter. */
(function (global) {
  function escapeAttr(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function katexAvailable() {
    return typeof global.katex === "object" && typeof global.katex.render === "function";
  }

  function renderOne(el) {
    const latex = el.getAttribute("data-latex");
    if (!latex) return;
    const display = el.getAttribute("data-display") === "1";
    if (!katexAvailable()) {
      el.textContent = display ? `$$${latex}$$` : `$${latex}$`;
      return;
    }
    try {
      // 清空后再渲染，避免重复套娃
      el.textContent = "";
      global.katex.render(latex, el, {
        throwOnError: false,
        displayMode: display,
        output: "html",
        strict: "ignore",
      });
    } catch {
      el.textContent = latex;
    }
  }

  /** Upgrade $...$ / $$...$$ / \(...\) / \[...\] into data-latex nodes, then render. */
  function normalizeLegacyMath(root) {
    if (!root) return;
    const html = root.innerHTML;
    if (
      !html ||
      (!html.includes("$") &&
        !html.includes("\\(") &&
        !html.includes("\\[") &&
        !html.includes("mp-math"))
    ) {
      return;
    }

    let next = html;
    // $$ block first, then $ inline (avoid eating $$)
    next = next.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
      return `<div class="mp-math mp-math-block" contenteditable="false" data-latex="${escapeAttr(tex.trim())}" data-display="1"></div>`;
    });
    next = next.replace(/\$([^\$\n]+?)\$/g, (_, tex) => {
      return `<span class="mp-math mp-math-inline" contenteditable="false" data-latex="${escapeAttr(tex.trim())}" data-display="0"></span>`;
    });
    next = next.replace(/\\\(([\s\S]+?)\\\)/g, (_, tex) => {
      return `<span class="mp-math mp-math-inline" contenteditable="false" data-latex="${escapeAttr(tex.trim())}" data-display="0"></span>`;
    });
    next = next.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => {
      return `<div class="mp-math mp-math-block" contenteditable="false" data-latex="${escapeAttr(tex.trim())}" data-display="1"></div>`;
    });

    if (next !== html) root.innerHTML = next;

    root.querySelectorAll(".mp-math-inline, .mp-math-block").forEach((el) => {
      if (el.hasAttribute("data-latex") && el.getAttribute("data-latex")) return;
      const raw = (el.textContent || "").trim();
      const mInline = raw.match(/^\\\(([\s\S]*)\\\)$/) || raw.match(/^\$([\s\S]*)\$$/);
      const mBlock = raw.match(/^\\\[([\s\S]*)\\\]$/) || raw.match(/^\$\$([\s\S]*)\$\$$/);
      if (mInline) {
        el.classList.add("mp-math", "mp-math-inline");
        el.setAttribute("data-latex", mInline[1].trim());
        el.setAttribute("data-display", "0");
        el.contentEditable = "false";
      } else if (mBlock) {
        el.classList.add("mp-math", "mp-math-block");
        el.setAttribute("data-latex", mBlock[1].trim());
        el.setAttribute("data-display", "1");
        el.contentEditable = "false";
      }
    });
  }

  function renderMathIn(root) {
    if (!root) return;
    normalizeLegacyMath(root);
    root.querySelectorAll(".mp-math[data-latex]").forEach(renderOne);
  }

  function mathHtml(latex, display) {
    const tex = String(latex || "").trim();
    const cls = display ? "mp-math mp-math-block" : "mp-math mp-math-inline";
    const tag = display ? "div" : "span";
    return `<${tag} class="${cls}" contenteditable="false" data-latex="${escapeAttr(tex)}" data-display="${display ? "1" : "0"}"></${tag}>`;
  }

  global.MedPromptMath = {
    renderMathIn,
    mathHtml,
    katexAvailable,
  };
})(typeof window !== "undefined" ? window : globalThis);
