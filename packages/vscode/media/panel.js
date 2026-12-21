// Belief Diff webview. Builds the card from the state the extension posts.
// Every string from the card goes in with textContent, never as HTML.
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  const logo = app.dataset.logo;
  const full = document.body.classList.contains("full");
  let state;
  let pinDraft = "";

  const send = (msg) => vscode.postMessage(msg);
  // Same steps as CHECK_STEPS in extension.ts.
  const STEPS = ["Snapshot the change", "Find the beliefs it touches", "Ask the model about each one", "Prove breaks with probe tests"];

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function add(parent, ...kids) {
    for (const k of kids) if (k) parent.appendChild(k);
    return parent;
  }
  function button(cls, text, onClick, title) {
    const b = el("button", cls, text);
    if (title) b.title = title;
    b.addEventListener("click", onClick);
    if (state && (state.busy || state.checking) && !/icon-btn/.test(cls)) b.disabled = true;
    return b;
  }

  function tone(item) {
    if (item.source === "probe") return "proven";
    if (item.source === "static") return "broken";
    return item.verdict && item.verdict.verdict === "weakened" ? "weak" : "likely";
  }
  function sourceText(item) {
    if (item.sourceType === "pin") return (item.sourceRef || "").startsWith("pinned as test") ? "pinned as a test" : "pinned by you";
    if (item.sourceType === "prompt") return "from your prompt";
    return "from a code comment";
  }
  function afterLines(item) {
    const ev = (item.verdict && item.verdict.evidence) || [];
    const seen = new Set();
    return ev.filter((e) => {
      const key = e.file + ":" + e.line;
      if (e.side !== "after" || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function header() {
    const h = el("div", "head");
    const img = el("img");
    img.src = logo;
    img.alt = "";
    const words = el("div");
    const name = el("div", "name", "Belief ");
    add(name, el("b", null, "Diff"));
    add(words, name, el("div", "tag", "Know what changed in what you know"));
    const tools = el("div", "tools");
    add(tools, button("icon-btn", "⟳", () => send({ type: "refresh" }), "Refresh"));
    if (!full) add(tools, button("icon-btn", "⤢", () => send({ type: "openCard" }), "Open the card in a big tab"));
    return add(h, img, words, tools);
  }

  function hero(card) {
    const broken = card.items.length;
    const weak = card.items.filter((i) => i.verdict && i.verdict.verdict === "weakened").length;
    const h = el("div", "hero " + (card.totalBeliefs === 0 ? "idle" : broken > 0 ? "bad" : "good"));
    const big = el("div", "big");
    const text = el("div");
    if (card.totalBeliefs === 0) {
      add(text, el("div", "title", "No beliefs yet"), el("div", "sub", "Pin one below, or let the Claude Code hooks pick them up from your prompts."));
      add(big, text);
    } else if (!card.current) {
      h.className = "hero idle";
      add(big, el("div", "num", card.totalBeliefs));
      add(text, el("div", "title", card.totalBeliefs === 1 ? "belief watched" : "beliefs watched"), el("div", "sub", "Let your agent work, then run a check."));
      add(big, text);
    } else {
      add(big, el("div", "pulse"), el("div", "num", broken > 0 ? broken : card.totalBeliefs));
      const title = broken > 0 ? (broken === 1 ? "belief broke" : "beliefs broke or weakened") : card.totalBeliefs === 1 ? "belief holds" : "beliefs all hold";
      add(text, el("div", "title", title), el("div", "sub", broken > 0 ? "out of your " + card.totalBeliefs + " beliefs" : "nothing you believe was broken"));
      add(big, text);
    }
    add(h, big);
    const n = card.changedFiles.length;
    add(h, el("div", "sub", n + (n === 1 ? " file" : " files") + " changed since checkpoint " + card.baseline.slice(0, 7) + "  ·  " + card.provider));
    const stats = el("div", "stats");
    const stat = (cls, num, label) => add(el("div", "stat " + cls), el("div", "n", num), el("div", "l", label));
    add(stats, stat("red", broken - weak, "broke"), stat("amber", weak, "weakened"), stat("green", card.holds + card.fixed.length, "hold"), stat("", card.untouched, "untouched"));
    return add(h, stats);
  }

  function checkBlock() {
    const wrap = el("div");
    const label = state.checking ? "Checking..." : "▶  Run check";
    const run = button("run", label, () => send({ type: "check" }));
    add(wrap, run);
    const quick = el("div", "quick");
    const focusPin = () => {
      const i = app.querySelector(".pin input");
      if (i) { i.scrollIntoView({ behavior: "smooth", block: "center" }); i.focus(); }
    };
    add(
      quick,
      button("qbtn", "＋  Pin belief", focusPin),
      full ? button("qbtn", "⟳  Refresh", () => send({ type: "refresh" })) : button("qbtn", "⤢  Big view", () => send({ type: "openCard" })),
      button("qbtn", "🌐  Dashboard", () => send({ type: "dashboard" })),
      button("qbtn", "✓  Close card", () => send({ type: "ack" }), "The code as it is now becomes the new checkpoint"),
    );
    add(wrap, quick);
    if (state.checking) {
      const scan = el("div", "scan");
      add(scan, el("div", "what", "Reviewing the change against your beliefs"));
      const steps = el("ol", "stepper");
      STEPS.forEach((name, i) => {
        const done = i < state.stage;
        const now = i === state.stage;
        const li = el("li", done ? "done" : now ? "now" : "todo");
        add(li, el("span", "dot", done ? "✓" : ""), el("span", null, name));
        add(steps, li);
      });
      add(scan, steps, el("div", "line", state.progress || "Working..."));
      add(scan, el("div", "hint", "On a free local model this can take a few minutes."));
      add(wrap, scan);
    }
    return wrap;
  }

  function probeBlock(item) {
    const p = item.probe;
    if (!p) return null;
    const box = el("div", "probe");
    const steps = el("div", "steps");
    const base = (p.baselineSha || "").slice(0, 7);
    const now = (p.currentSha || "").slice(0, 7);
    if (p.before) add(steps, el("span", "step " + (p.before.passed ? "ok" : "bad"), (p.before.passed ? "✓ passed" : "✗ failed") + " on checkpoint " + base));
    if (p.before && p.after) add(steps, el("span", "arrow", "→"));
    if (p.after) add(steps, el("span", "step " + (p.after.passed ? "ok" : "bad"), (p.after.passed ? "✓ passes" : "✗ fails") + " now " + now));
    if (!p.before && !p.after && p.summary) add(steps, el("span", "meta", p.summary));
    add(box, steps);
    if (p.failure) add(box, el("div", "fail", p.failure));
    else if (p.outcome === "not_reproduced" && item.verdict && item.verdict.verdict !== "holds") add(box, el("div", "note", "The probe passed on the new code too, so this one isn't confirmed."));
    add(box, button("link", "Show probe test  ›", () => send({ type: "action", action: "showProbe", id: item.id })));
    return box;
  }

  function verdictCard(item, fixed) {
    const t = fixed ? "fixed" : tone(item);
    const isNew = !fixed && state.justBroke.includes(item.id);
    const c = el("div", "card " + t + (isNew ? " new" : ""));
    const badges = el("div", "badges");
    add(badges, el("span", "badge " + t, fixed ? "FIXED" : item.label || "BROKEN"));
    if (isNew) add(badges, el("span", "badge newtag", "NEW"));
    add(badges, el("span", "meta", "#" + item.id + " · " + item.kind + (item.criticality && item.criticality !== "normal" ? " · " + item.criticality : "") + " · " + sourceText(item)));
    add(c, badges, el("h3", null, item.text));
    const v = item.verdict;
    if (v && v.reason) add(c, el("p", "reason", v.reason));
    if (!fixed) {
      for (const e of afterLines(item).slice(0, 2)) {
        const code = button("code", null, () => send({ type: "open", file: e.file, line: e.line }), "Open " + e.file + ":" + e.line);
        const at = el("div", "at");
        add(at, el("span", null, e.file + ":" + e.line), el("span", null, "open ›"));
        add(code, at, el("div", "src", e.snippet.trim()));
        add(c, code);
      }
      if (v && v.counterexample) {
        const ex = el("div", "example");
        add(ex, el("b", null, "Example: "), document.createTextNode(v.counterexample));
        add(c, ex);
      }
    }
    add(c, probeBlock(item));
    const actions = el("div", "actions");
    if (fixed) {
      add(actions, button("btn good", "📌 Pin as test", () => send({ type: "action", action: "pinTest", id: item.id })));
    } else {
      add(actions, button("btn primary", "🔧 Fix", () => send({ type: "action", action: "fix", id: item.id })));
      if (item.probe) {
        add(actions, button("btn", "↻ Re-run probe", () => send({ type: "action", action: "probe", id: item.id })));
        add(actions, button("btn", "📌 Pin as test", () => send({ type: "action", action: "pinTest", id: item.id })));
      }
      add(actions, button("btn", "Accept", () => send({ type: "action", action: "accept", id: item.id }), "You no longer believe this: remove it"));
    }
    return add(c, actions);
  }

  function pinForm() {
    const wrap = el("div");
    add(wrap, el("div", "section", "Pin a belief"));
    const form = el("form", "pin");
    const input = el("input");
    input.placeholder = "students can only see their own orders";
    input.value = pinDraft;
    input.addEventListener("input", () => (pinDraft = input.value));
    const go = el("button", "btn", "Pin");
    go.type = "submit";
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!input.value.trim()) return;
      send({ type: "pin", text: input.value.trim() });
      pinDraft = "";
    });
    return add(wrap, add(form, input, go));
  }

  function welcome() {
    const w = el("div", "welcome");
    const img = el("img");
    img.src = logo;
    img.alt = "";
    add(w, img, el("h2", null, "Belief Diff isn't set up here yet"));
    add(w, el("p", null, "It remembers what you believe about this code and tells you when an AI agent's change breaks it. Free, local, no account."));
    add(w, button("run", "Set up in this folder", () => send({ type: "init" })));
    const ol = el("ol");
    add(ol, el("li", null, "Runs bd init: a local store and a first checkpoint."), el("li", null, "Pin what matters, like \"students can only see their own orders\"."), el("li", null, "Let your agent work, then Run check."));
    add(w, ol);
    if (state.problem && !/isn't set up|Open a folder/.test(state.problem)) add(w, el("div", "error", state.problem));
    return w;
  }

  function render() {
    if (!state) return;
    const focused = document.activeElement && document.activeElement.tagName === "INPUT";
    app.replaceChildren();
    add(app, header());
    if (!state.card) {
      if (state.notSetUp) add(app, welcome());
      else {
        add(app, el("div", "error", state.problem || "Loading..."));
        add(app, button("btn", "Retry", () => send({ type: "refresh" })));
      }
      return;
    }
    const card = state.card;
    add(app, hero(card), checkBlock());
    if (card.items.length) {
      const files = new Map();
      for (const item of card.items) for (const e of afterLines(item)) {
        const f = files.get(e.file) || { line: e.line, n: 0, bad: false };
        f.n++;
        f.bad = f.bad || tone(item) === "proven" || tone(item) === "broken";
        files.set(e.file, f);
      }
      if (files.size) {
        add(app, el("div", "section", "Files to look at"));
        const list = el("div", "files");
        for (const [file, f] of files) {
          const row = button("file", null, () => send({ type: "open", file, line: f.line }), "Open " + file);
          const name = file.split("/").pop();
          const dir = file.slice(0, file.length - name.length);
          add(row, el("span", "ficon", "{ }"), el("span", "fname", name), el("span", "fdir", dir), el("span", "fcount " + (f.bad ? "bad" : "weak"), f.n));
          add(list, row);
        }
        add(app, list);
      }
      add(app, el("div", "section", "Broke or weakened"));
      for (const item of card.items) add(app, verdictCard(item, false));
    }
    if (card.fixed.length) {
      add(app, el("div", "section", "Fixed since the checkpoint"));
      for (const item of card.fixed) add(app, verdictCard(item, true));
    }
    if (card.undecided.length) {
      add(app, el("div", "section", "Not decided"));
      for (const item of card.undecided) {
        const m = el("div", "mini");
        add(m, el("span", null, "#" + item.id + " " + item.text), el("span", "why", item.note || "the model couldn't tell"));
        add(app, m);
      }
    }
    add(app, pinForm());
    if (state.busy) add(app, add(el("div", "toast"), el("div", "spin"), el("span", null, state.busy)));
    if (focused) {
      const i = app.querySelector(".pin input");
      if (i) i.focus();
    }
  }

  window.addEventListener("message", (e) => {
    if (e.data && e.data.type === "state") {
      state = e.data.state;
      render();
    }
  });
  send({ type: "ready" });
})();
