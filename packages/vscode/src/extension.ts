import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { errorLine, runBd } from "./bd.js";
import {
  headline,
  locationsOf,
  newBreaks,
  parseCard,
  pinnedPath,
  problemsFor,
  severityOf,
  statusText,
  terminalLine,
  type Card,
  type CardItem,
} from "./model.js";

const STORE_DIR = ".belief-diff";

/** What every Belief Diff webview (sidebar and editor tab) is sent. */
export interface ViewState {
  card?: Card;
  problem?: string;
  notSetUp: boolean;
  checking: boolean;
  progress?: string;
  /** Index into CHECK_STEPS while a check runs. */
  stage: number;
  busy?: string;
  hasClaude: boolean;
  justBroke: number[];
}

type FromView =
  | { type: "ready" }
  | { type: "refresh" | "check" | "ack" | "init" | "openCard" | "dashboard" }
  | { type: "pin"; text: string }
  | { type: "action"; action: "fix" | "probe" | "pinTest" | "accept" | "showProbe"; id: number }
  | { type: "open"; file: string; line: number };

export function activate(context: vscode.ExtensionContext): BeliefDiff {
  const ext = new BeliefDiff(context);
  context.subscriptions.push(ext);
  void ext.refresh();
  return ext;
}

export function deactivate(): void {}

export class BeliefDiff implements vscode.WebviewViewProvider, vscode.CodeLensProvider, vscode.Disposable {
  card: Card | undefined;
  private problem: string | undefined;
  private root: string | undefined;
  private refreshing = false;
  private checking = false;
  private progress: string | undefined;
  private stage = 0;
  private busy: string | undefined;
  private hasClaude = false;
  private justBroke: number[] = [];
  private seen = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly views = new Set<vscode.Webview>();
  private cardPanel: vscode.WebviewPanel | undefined;
  private readonly lensChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.lensChanged.event;
  private readonly diagnostics = vscode.languages.createDiagnosticCollection("belief-diff");
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  private readonly output = vscode.window.createOutputChannel("Belief Diff");
  private readonly disposables: vscode.Disposable[] = [];
  private terminal: vscode.Terminal | undefined;
  private readonly media: vscode.Uri;
  private readonly brokenLine: vscode.TextEditorDecorationType;
  private readonly comments = vscode.comments.createCommentController("beliefDiff", "Belief Diff");
  private threads: { thread: vscode.CommentThread; id: number }[] = [];
  private readonly weakLine: vscode.TextEditorDecorationType;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.media = vscode.Uri.joinPath(context.extensionUri, "media");
    this.brokenLine = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: "rgba(255, 42, 84, 0.14)",
      border: "1px solid rgba(255, 42, 84, 0.6)",
      borderWidth: "0 0 0 3px",
      overviewRulerColor: "#FF2A54",
      overviewRulerLane: vscode.OverviewRulerLane.Full,
      gutterIconPath: vscode.Uri.joinPath(this.media, "gutter-broken.svg"),
      gutterIconSize: "contain",
    });
    this.weakLine = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: "rgba(245, 166, 35, 0.12)",
      border: "1px solid rgba(245, 166, 35, 0.55)",
      borderWidth: "0 0 0 3px",
      overviewRulerColor: "#F5A623",
      overviewRulerLane: vscode.OverviewRulerLane.Full,
      gutterIconPath: vscode.Uri.joinPath(this.media, "gutter-weak.svg"),
      gutterIconSize: "contain",
    });
    this.status.command = "beliefDiff.openCard";
    const cmd = (id: string, fn: (...args: any[]) => unknown) => vscode.commands.registerCommand(id, fn);
    this.disposables.push(
      this.diagnostics,
      this.comments,
      this.status,
      this.output,
      this.lensChanged,
      this.brokenLine,
      this.weakLine,
      vscode.window.registerWebviewViewProvider("beliefDiff.panel", this, { webviewOptions: { retainContextWhenHidden: true } }),
      vscode.languages.registerCodeLensProvider({ scheme: "file" }, this),
      cmd("beliefDiff.refresh", () => this.refresh(true)),
      cmd("beliefDiff.focus", () => vscode.commands.executeCommand("beliefDiff.panel.focus")),
      cmd("beliefDiff.openCard", () => this.openCard()),
      cmd("beliefDiff.check", () => this.check()),
      cmd("beliefDiff.pinBelief", (text?: string) => this.pinBelief(text)),
      cmd("beliefDiff.dashboard", () => this.inTerminal(["dashboard"])),
      cmd("beliefDiff.ack", () => this.ack()),
      cmd("beliefDiff.init", () => this.inTerminal(["init"])),
      cmd("beliefDiff.fix", (id?: number) => this.fix(id)),
      cmd("beliefDiff.probe", (id?: number) => this.probe(id)),
      cmd("beliefDiff.pinTest", (id?: number) => this.pinTest(id)),
      cmd("beliefDiff.accept", (id?: number) => this.accept(id)),
      cmd("beliefDiff.open", (file: string, line: number) => this.openAt(file, line)),
      // Buttons on the review comment in the editor: VS Code passes the thread.
      cmd("beliefDiff.thread.fix", (t: vscode.CommentThread) => this.fix(this.threadId(t))),
      cmd("beliefDiff.thread.probe", (t: vscode.CommentThread) => this.probe(this.threadId(t))),
      cmd("beliefDiff.thread.pinTest", (t: vscode.CommentThread) => this.pinTest(this.threadId(t))),
      cmd("beliefDiff.thread.accept", (t: vscode.CommentThread) => this.accept(this.threadId(t))),
      cmd("beliefDiff.thread.card", () => this.openCard()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.decorate()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("beliefDiff")) void this.refresh();
      }),
      vscode.window.onDidCloseTerminal((t) => {
        if (t === this.terminal) {
          this.terminal = undefined;
          void this.refresh();
        }
      }),
    );
    // The hooks and the CLI write the store; refresh when it changes.
    const watcher = vscode.workspace.createFileSystemWatcher(`**/${STORE_DIR}/beliefs.db*`);
    const soon = () => this.refreshSoon();
    this.disposables.push(watcher, watcher.onDidChange(soon), watcher.onDidCreate(soon), watcher.onDidDelete(soon));
    void commandExists("claude").then((yes) => {
      this.hasClaude = yes;
      this.push();
    });
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.cardPanel?.dispose();
    for (const d of this.disposables) d.dispose();
  }

  private setting(): string {
    return vscode.workspace.getConfiguration("beliefDiff").get<string>("bdPath", "");
  }

  /** The workspace folder that has a .belief-diff store, else the first folder. */
  private findRoot(): string | undefined {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const withStore = folders.find((f) => existsSync(join(f.uri.fsPath, STORE_DIR, "beliefs.db")));
    return (withStore ?? folders[0])?.uri.fsPath;
  }

  /** The store's files as they are on disk: reading the card doesn't change this, writing does. */
  private storeSignature(): string {
    if (!this.root) return "";
    return ["beliefs.db", "beliefs.db-wal"]
      .map((f) => {
        try {
          const st = statSync(join(this.root!, STORE_DIR, f));
          return `${st.size}:${st.mtimeMs}`;
        } catch {
          return "-";
        }
      })
      .join("|");
  }

  /** Debounced refresh for store changes; skipped when the files didn't really change (our own reads). */
  private refreshSoon(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.checking) return;
      if (this.refreshing) return this.refreshSoon();
      if (this.storeSignature() !== this.seen) void this.refresh();
    }, 700);
  }

  async refresh(loud = false): Promise<void> {
    this.root = this.findRoot();
    if (this.refreshing) return;
    this.refreshing = true;
    this.seen = this.storeSignature();
    try {
      if (!this.root) {
        this.setCard(undefined, "Open a folder to use Belief Diff.");
      } else if (!existsSync(join(this.root, STORE_DIR, "beliefs.db"))) {
        this.setCard(undefined, "Belief Diff isn't set up in this folder.");
      } else {
        const r = await runBd(this.setting(), ["card", "--json"], this.root);
        if (r.code !== 0) throw new Error(errorLine(r));
        this.setCard(parseCard(r.stdout));
      }
    } catch (err) {
      this.setCard(undefined, (err as Error).message);
      if (loud) void vscode.window.showErrorMessage(`Belief Diff: ${(err as Error).message}`);
    } finally {
      this.refreshing = false;
    }
  }

  private setCard(card: Card | undefined, problem?: string): void {
    const fresh = card ? newBreaks(this.card, card) : [];
    this.card = card;
    this.problem = problem;
    if (fresh.length > 0) this.justBroke = fresh.map((i) => i.id);
    void vscode.commands.executeCommand("setContext", "beliefDiff.ready", !!card);

    this.diagnostics.clear();
    if (card && vscode.workspace.getConfiguration("beliefDiff").get<boolean>("showProblems", true)) {
      const byFile = new Map<string, vscode.Diagnostic[]>();
      for (const p of problemsFor(card)) {
        const d = new vscode.Diagnostic(
          new vscode.Range(p.line, 0, p.line, Number.MAX_SAFE_INTEGER),
          p.message,
          p.severity === "error" ? vscode.DiagnosticSeverity.Error : p.severity === "warning" ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information,
        );
        d.source = "Belief Diff";
        d.code = `#${p.beliefId}`;
        const list = byFile.get(p.file) ?? [];
        list.push(d);
        byFile.set(p.file, list);
      }
      // Use VS Code's own path for the folder: git may spell it differently (8.3 names, slashes on Windows).
      const base = this.root ?? card.root;
      for (const [file, list] of byFile) this.diagnostics.set(vscode.Uri.file(join(base, file)), list);
    }

    const broken = card?.items.length ?? 0;
    this.status.text = `$(${broken > 0 ? "error" : "pass-filled"}) ${statusText(card)}`;
    this.status.tooltip = card ? `${headline(card)} Click to open the card.` : problem;
    this.status.backgroundColor = broken > 0 ? new vscode.ThemeColor("statusBarItem.errorBackground") : undefined;
    if (card) this.status.show();
    else this.status.hide();

    this.decorate();
    this.reviewComments();
    this.lensChanged.fire();
    this.push();
    if (fresh.length > 0) this.alert(fresh);
  }

  /** A break the last card didn't have: say so loudly, once. */
  private alert(fresh: CardItem[]): void {
    if (!vscode.workspace.getConfiguration("beliefDiff").get<boolean>("alertOnBreak", true)) return;
    const first = fresh[0]!;
    const more = fresh.length > 1 ? ` (+${fresh.length - 1} more)` : "";
    const show = severityOf(first) === "error" ? vscode.window.showErrorMessage : vscode.window.showWarningMessage;
    void show(`Belief Diff caught a break: ${first.label} #${first.id} "${first.text}"${more}`, "Show card", "Fix").then((choice) => {
      if (choice === "Show card") void this.openCard();
      if (choice === "Fix") void this.fix(first.id);
    });
    if (vscode.workspace.getConfiguration("beliefDiff").get<boolean>("openCardOnBreak", true)) void this.openCard(true);
  }

  // ---- editor: highlighted lines and CodeLens ----

  private lineItems(): { file: string; line: number; item: CardItem }[] {
    if (!this.card) return [];
    return this.card.items.flatMap((item) => locationsOf(item).map((loc) => ({ file: loc.file, line: loc.line, item })));
  }

  private relative(uri: vscode.Uri): string | undefined {
    const root = this.root;
    if (!root) return undefined;
    const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
    const r = norm(root);
    const f = norm(uri.fsPath);
    const same = process.platform === "win32" ? f.toLowerCase().startsWith(`${r.toLowerCase()}/`) : f.startsWith(`${r}/`);
    return same ? f.slice(r.length + 1) : undefined;
  }

  private decorate(): void {
    const lines = this.lineItems();
    for (const editor of vscode.window.visibleTextEditors) {
      const rel = this.relative(editor.document.uri);
      const here = lines.filter((l) => l.file === rel && l.line <= editor.document.lineCount);
      const options = (sev: "error" | "warning") =>
        here
          .filter((l) => (severityOf(l.item) === "error") === (sev === "error"))
          .map((l) => ({
            range: new vscode.Range(l.line - 1, 0, l.line - 1, 0),
            hoverMessage: new vscode.MarkdownString(
              `**Belief Diff: ${l.item.label} #${l.item.id}**\n\n_${l.item.text}_\n\n${l.item.verdict?.reason ?? ""}${l.item.verdict?.counterexample ? `\n\n**Example:** ${l.item.verdict.counterexample}` : ""}`,
            ),
          }));
      editor.setDecorations(this.brokenLine, options("error"));
      editor.setDecorations(this.weakLine, options("warning"));
    }
  }

  private threadId(t: vscode.CommentThread | undefined): number | undefined {
    return this.threads.find((x) => x.thread === t)?.id;
  }

  /** A review comment on each line that broke a belief, with Fix / Re-run probe / Pin / Accept on it. */
  private reviewComments(): void {
    for (const { thread } of this.threads) thread.dispose();
    this.threads = [];
    if (!this.root || !vscode.workspace.getConfiguration("beliefDiff").get<boolean>("inlineComments", true)) return;
    const seen = new Set<number>();
    for (const { file, line, item } of this.lineItems()) {
      // One thread per belief, on its first evidence line.
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const body = new vscode.MarkdownString(reviewMarkdown(item));
      body.supportThemeIcons = true;
      const comment: vscode.Comment = {
        body,
        mode: vscode.CommentMode.Preview,
        author: { name: "Belief Diff", iconPath: vscode.Uri.joinPath(this.media, "belief-diff-color.png") },
        label: item.label,
      };
      const thread = this.comments.createCommentThread(vscode.Uri.file(join(this.root, file)), new vscode.Range(line - 1, 0, line - 1, 0), [comment]);
      thread.label = `Belief #${item.id} ${item.label ?? ""}`.trim();
      thread.canReply = false;
      thread.contextValue = item.probe ? "belief.probe" : "belief";
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      thread.state = vscode.CommentThreadState.Unresolved;
      this.threads.push({ thread, id: item.id });
    }
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const rel = this.relative(document.uri);
    if (!rel) return [];
    const lenses: vscode.CodeLens[] = [];
    for (const { line, item } of this.lineItems().filter((l) => l.file === rel && l.line <= document.lineCount)) {
      const range = new vscode.Range(line - 1, 0, line - 1, 0);
      const icon = severityOf(item) === "error" ? "$(error)" : "$(warning)";
      lenses.push(
        new vscode.CodeLens(range, { title: `${icon} Belief #${item.id} ${item.label}: ${item.text}`, command: "beliefDiff.openCard" }),
        new vscode.CodeLens(range, { title: "$(wrench) Fix", command: "beliefDiff.fix", arguments: [item.id] }),
      );
      if (item.probe) lenses.push(new vscode.CodeLens(range, { title: "$(beaker) Re-run probe", command: "beliefDiff.probe", arguments: [item.id] }));
    }
    return lenses;
  }

  // ---- webviews ----

  resolveWebviewView(view: vscode.WebviewView): void {
    this.attach(view.webview, "side");
    view.onDidDispose(() => this.views.delete(view.webview));
  }

  async openCard(quiet = false): Promise<void> {
    if (this.cardPanel) {
      if (!quiet) this.cardPanel.reveal(vscode.ViewColumn.Beside);
      return;
    }
    const panel = vscode.window.createWebviewPanel("beliefDiff.card", "Belief Diff", { viewColumn: vscode.ViewColumn.Beside, preserveFocus: quiet }, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [this.media],
    });
    panel.iconPath = vscode.Uri.joinPath(this.media, "belief-diff-logo.png");
    this.cardPanel = panel;
    this.attach(panel.webview, "full");
    panel.onDidDispose(() => {
      this.views.delete(panel.webview);
      this.cardPanel = undefined;
    });
  }

  private attach(webview: vscode.Webview, layout: "side" | "full"): void {
    webview.options = { enableScripts: true, localResourceRoots: [this.media] };
    webview.html = this.html(webview, layout);
    webview.onDidReceiveMessage((m: FromView) => this.onMessage(m));
    this.views.add(webview);
  }

  viewState(): ViewState {
    return {
      card: this.card,
      problem: this.problem,
      notSetUp: !this.card && (!this.problem || /isn't set up|Open a folder/.test(this.problem)),
      checking: this.checking,
      progress: this.progress,
      stage: this.stage,
      busy: this.busy,
      hasClaude: this.hasClaude,
      justBroke: this.justBroke,
    };
  }

  private push(): void {
    const state = this.viewState();
    for (const w of this.views) void w.postMessage({ type: "state", state });
  }

  private async onMessage(m: FromView): Promise<void> {
    switch (m.type) {
      case "ready":
        return this.push();
      case "refresh":
        return this.refresh(true);
      case "check":
        return this.check();
      case "ack":
        return this.ack();
      case "init":
        return this.inTerminal(["init"]);
      case "openCard":
        return this.openCard();
      case "dashboard":
        return this.inTerminal(["dashboard"]);
      case "pin":
        return this.pinBelief(m.text);
      case "open":
        return this.openAt(m.file, m.line);
      case "action":
        if (m.action === "fix") return this.fix(m.id);
        if (m.action === "probe") return this.probe(m.id);
        if (m.action === "pinTest") return this.pinTest(m.id);
        if (m.action === "accept") return this.accept(m.id);
        if (m.action === "showProbe") {
          const p = this.find(m.id)?.probe;
          if (p) return this.openAt(p.path, 1);
        }
    }
  }

  private html(webview: vscode.Webview, layout: "side" | "full"): string {
    const nonce = randomBytes(16).toString("base64");
    const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.media, f)).toString();
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${uri("panel.css")}">
<title>Belief Diff</title>
</head>
<body class="${layout}">
<div id="app" data-logo="${uri("belief-diff-logo.png")}"></div>
<script nonce="${nonce}" src="${uri("panel.js")}"></script>
</body>
</html>`;
  }

  // ---- actions (all through the bd CLI) ----

  private find(id: number): CardItem | undefined {
    const c = this.card;
    return c ? [...c.items, ...c.fixed, ...c.undecided].find((i) => i.id === id) : undefined;
  }

  private async pick(id: number | undefined, verb: string): Promise<CardItem | undefined> {
    if (typeof id === "number") return this.find(id) ?? ({ id, text: `belief #${id}`, kind: "", criticality: "" } as CardItem);
    const items = [...(this.card?.items ?? []), ...(this.card?.fixed ?? [])];
    if (items.length === 0) {
      void vscode.window.showInformationMessage("Belief Diff: no broken beliefs on the card.");
      return undefined;
    }
    const choice = await vscode.window.showQuickPick(
      items.map((item) => ({ label: `#${item.id} ${item.text}`, description: item.label, item })),
      { placeHolder: `Which belief do you want to ${verb}?` },
    );
    return choice?.item;
  }

  private setBusy(text: string | undefined): void {
    this.busy = text;
    this.push();
  }

  /** Run bd, log its output, then refresh. Returns stdout, or undefined on failure. */
  private async run(args: string[], title: string): Promise<string | undefined> {
    const root = this.root ?? this.findRoot();
    if (!root) return undefined;
    this.output.appendLine(`> bd ${args.join(" ")}`);
    this.setBusy(title);
    try {
      const r = await runBd(this.setting(), args, root, (line) => this.output.appendLine(line));
      if (r.stderr.trim()) this.output.appendLine(r.stderr.trim());
      if (r.code !== 0) {
        void vscode.window.showErrorMessage(`Belief Diff: ${errorLine(r)}`, "Show output").then((x) => x && this.output.show());
        return undefined;
      }
      return r.stdout;
    } catch (err) {
      void vscode.window.showErrorMessage(`Belief Diff: ${(err as Error).message}`);
      return undefined;
    } finally {
      this.setBusy(undefined);
      await this.refresh();
    }
  }

  private inTerminal(args: string[]): void {
    const root = this.root ?? this.findRoot();
    if (!root) return;
    if (!this.terminal) this.terminal = vscode.window.createTerminal({ name: "Belief Diff", cwd: root });
    this.terminal.show();
    this.terminal.sendText(terminalLine(this.setting(), args));
  }

  async check(): Promise<void> {
    const root = this.root ?? this.findRoot();
    if (!root || this.checking) return;
    this.checking = true;
    this.progress = "Starting the check...";
    this.stage = 0;
    let cardStarted = false;
    this.push();
    this.output.appendLine("> bd check");
    try {
      const r = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: "Belief Diff: checking" },
        () =>
          runBd(this.setting(), ["check"], root, (line) => {
            this.output.appendLine(line);
            const t = line.trim();
            // After the check, bd prints the card itself: stop following there.
            if (t.startsWith("Belief Diff:")) cardStarted = true;
            if (!t || cardStarted) return;
            this.progress = t.slice(0, 140);
            this.stage = Math.max(this.stage, checkStage(t));
            this.push();
          }),
      );
      if (r.code !== 0) void vscode.window.showErrorMessage(`Belief Diff: ${errorLine(r)}`, "Show output").then((x) => x && this.output.show());
    } catch (err) {
      void vscode.window.showErrorMessage(`Belief Diff: ${(err as Error).message}`);
    } finally {
      this.checking = false;
      this.progress = undefined;
      await this.refresh();
      if (this.card && this.card.items.length === 0) void vscode.window.showInformationMessage(`Belief Diff: ${headline(this.card)}`);
    }
  }

  private async pinBelief(given?: string): Promise<void> {
    const text =
      given ??
      (await vscode.window.showInputBox({ prompt: "A belief you hold about this code", placeHolder: "students can only see their own orders" }));
    if (!text?.trim()) return;
    const out = await this.run(["pin", text.trim()], "Pinning your belief...");
    if (out) void vscode.window.showInformationMessage(out.trim().split(/\r?\n/)[0] ?? "Pinned.");
  }

  /** Fix needs no paid tool: the prompt can go to any chat. Claude Code is offered only when it's installed. */
  async fix(id?: number): Promise<void> {
    const item = await this.pick(id, "fix");
    if (!item || !this.root) return;
    const out = await this.run(["fix", String(item.id)], `Writing a repair prompt for #${item.id}...`);
    if (out === undefined) return;
    const file = join(this.root, STORE_DIR, `fix-${item.id}.md`);
    const prompt = existsSync(file) ? readFileSync(file, "utf8") : out;
    const hasChat = (await vscode.commands.getCommands(true)).includes("workbench.action.chat.open");
    type Choice = vscode.QuickPickItem & { id: "copy" | "chat" | "claude" | "file" };
    const choices: Choice[] = [
      { id: "copy", label: "$(copy) Copy the repair prompt", detail: "Paste it into any AI chat or agent you use. Free." },
      ...(hasChat ? [{ id: "chat", label: "$(comment-discussion) Send it to VS Code chat", detail: "Opens the chat panel with the prompt filled in (GitHub Copilot has a free plan)." } as Choice] : []),
      ...(this.hasClaude ? [{ id: "claude", label: "$(sparkle) Let Claude Code fix it", detail: "Runs bd fix --run in a terminal." } as Choice] : []),
      { id: "file", label: "$(go-to-file) Open the prompt file", detail: `${STORE_DIR}/fix-${item.id}.md` },
    ];
    const choice = await vscode.window.showQuickPick(choices, { placeHolder: `Fix #${item.id}: ${item.text}`, ignoreFocusOut: true });
    if (!choice) return;
    if (choice.id === "copy") {
      await vscode.env.clipboard.writeText(prompt);
      void vscode.window.showInformationMessage(`Repair prompt for #${item.id} copied. After the fix, click "Re-run probe" to prove it.`);
    } else if (choice.id === "chat") {
      try {
        await vscode.commands.executeCommand("workbench.action.chat.open", { query: prompt });
      } catch {
        await vscode.env.clipboard.writeText(prompt);
        void vscode.window.showInformationMessage("The chat didn't open, so the prompt is on your clipboard instead.");
      }
    } else if (choice.id === "claude") {
      this.inTerminal(["fix", String(item.id), "--run"]);
    } else {
      await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
    }
  }

  async probe(id?: number): Promise<void> {
    const item = await this.pick(id, "re-check with its probe test");
    const root = this.root;
    if (!item || !root) return;
    this.output.appendLine(`> bd probe ${item.id}`);
    this.setBusy(`Running the probe test for #${item.id}...`);
    try {
      const r = await runBd(this.setting(), ["probe", String(item.id)], root, (l) => this.output.appendLine(l));
      // bd probe exits 1 when the belief is still broken: that's an answer, not an error.
      const first = r.stdout.split(/\r?\n/).find((l) => /^(PASS|FAIL)/.test(l));
      if (first?.startsWith("PASS")) {
        void vscode.window.showInformationMessage(`Belief Diff: ${first.replace(/\s+/g, " ")}`, "Pin as test").then((c) => c && this.pinTest(item.id));
      } else if (first) {
        void vscode.window.showWarningMessage(`Belief Diff: ${first.replace(/\s+/g, " ")}`, "Show output").then((x) => x && this.output.show());
      } else {
        void vscode.window.showErrorMessage(`Belief Diff: ${errorLine(r)}`);
      }
    } catch (err) {
      void vscode.window.showErrorMessage(`Belief Diff: ${(err as Error).message}`);
    } finally {
      this.setBusy(undefined);
      await this.refresh();
    }
  }

  async pinTest(id?: number): Promise<void> {
    const item = await this.pick(id, "pin as a test");
    if (!item) return;
    const out = await this.run(["pin", String(item.id)], `Saving #${item.id}'s probe as a test...`);
    if (out === undefined || !this.root) return;
    const path = pinnedPath(out);
    if (path) {
      await vscode.window.showTextDocument(vscode.Uri.file(join(this.root, path)), { preview: false });
      const msg = `Pinned #${item.id} as a test: ${path}. Commit it with your code.`;
      if (/fails on the code right now/.test(out)) void vscode.window.showWarningMessage(`${msg} It fails on the code right now, so fix the belief first.`);
      else void vscode.window.showInformationMessage(msg);
    }
  }

  async accept(id?: number): Promise<void> {
    const item = await this.pick(id, "accept");
    if (!item) return;
    const ok = await vscode.window.showWarningMessage(
      `Accept the change? You no longer believe "${item.text}", and #${item.id} is removed.`,
      { modal: true },
      "Accept",
    );
    if (ok === "Accept") await this.run(["accept", String(item.id)], `Accepting #${item.id}...`);
  }

  private async ack(): Promise<void> {
    const ok = await vscode.window.showWarningMessage("Close the card? The code as it is now becomes the new checkpoint.", { modal: true }, "Close card");
    if (ok !== "Close card") return;
    this.justBroke = [];
    await this.run(["ack"], "Closing the card...");
  }

  private async openAt(file: string, line: number): Promise<void> {
    const root = this.root ?? this.card?.root;
    if (!root) return;
    const path = join(root, file);
    if (!existsSync(path)) {
      void vscode.window.showWarningMessage(`Belief Diff: ${file} isn't in the workspace any more.`);
      return;
    }
    const pos = new vscode.Position(Math.max(0, line - 1), 0);
    await vscode.window.showTextDocument(vscode.Uri.file(path), {
      selection: new vscode.Range(pos, pos),
      preview: true,
      viewColumn: vscode.ViewColumn.One,
    });
  }
}

/** The review comment's text: verdict, belief, why, example and the probe's proof. */
export function reviewMarkdown(item: CardItem): string {
  const icon = severityOf(item) === "error" ? "$(error)" : "$(warning)";
  const lines = [`${icon} **${item.label ?? "BROKEN"}** · belief #${item.id} · ${item.kind}`, "", `### ${item.text}`, ""];
  if (item.verdict?.reason) lines.push(item.verdict.reason, "");
  if (item.verdict?.counterexample) lines.push(`**Example:** ${item.verdict.counterexample}`, "");
  const p = item.probe;
  if (p?.before && p.after) {
    lines.push(
      `$(beaker) **Probe test:** ${p.before.passed ? "$(check) passed" : "$(close) failed"} on checkpoint \`${(p.baselineSha ?? "").slice(0, 7)}\` → ${p.after.passed ? "$(check) passes" : "$(close) fails"} now${p.failure ? `: \`${p.failure}\`` : ""}`,
      "",
    );
  } else if (p?.summary) lines.push(`$(beaker) ${p.summary}`, "");
  return lines.join("\n");
}

/** The steps of a check, as the sidebar shows them; checkStage maps bd's progress lines onto them. */
export const CHECK_STEPS = ["Snapshot the change", "Find the beliefs it touches", "Ask the model about each one", "Prove breaks with probe tests"];

export function checkStage(line: string): number {
  if (/probe test/i.test(line)) return 3;
  if (/^#\d+ (holds|broken|weakened|unknown)|loading |judg/i.test(line)) return 2;
  if (/^Checking \d+ beliefs/.test(line)) return 1;
  return 0;
}

/** Is a program on PATH? Used to offer Claude Code only to people who have it. */
function commandExists(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = process.platform === "win32" ? spawn("where", [name], { windowsHide: true }) : spawn("sh", ["-c", `command -v ${name}`]);
    probe.on("error", () => resolve(false));
    probe.on("close", (code) => resolve(code === 0));
  });
}
