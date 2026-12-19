import { existsSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { errorLine, runBd } from "./bd.js";
import { headline, locationsOf, parseCard, pinnedPath, problemsFor, statusText, terminalLine, type Card, type CardItem } from "./model.js";

const STORE_DIR = ".belief-diff";

type Node =
  | { type: "group"; key: "attention" | "fixed" | "undecided"; label: string; items: CardItem[] }
  | { type: "belief"; item: CardItem; group: "attention" | "fixed" | "undecided" }
  | { type: "detail"; label: string; tooltip?: string; target?: { file: string; line: number } }
  | { type: "message"; label: string; command?: vscode.Command; icon?: string };

const GROUP_ICON = { attention: "error", fixed: "pass", undecided: "question" } as const;

export function activate(context: vscode.ExtensionContext): void {
  const ext = new BeliefDiff(context);
  context.subscriptions.push(ext);
  void ext.refresh();
}

export function deactivate(): void {}

class BeliefDiff implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private card: Card | undefined;
  private problem: string | undefined;
  private root: string | undefined;
  private refreshing = false;
  private quietUntil = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly diagnostics = vscode.languages.createDiagnosticCollection("belief-diff");
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  private readonly output = vscode.window.createOutputChannel("Belief Diff");
  private readonly disposables: vscode.Disposable[] = [];
  private terminal: vscode.Terminal | undefined;
  private view: vscode.TreeView<Node>;

  constructor(context: vscode.ExtensionContext) {
    this.view = vscode.window.createTreeView("beliefDiff.beliefs", { treeDataProvider: this, showCollapseAll: true });
    this.status.command = "beliefDiff.focus";
    const cmd = (id: string, fn: (...args: any[]) => unknown) => vscode.commands.registerCommand(id, fn);
    this.disposables.push(
      this.view,
      this.diagnostics,
      this.status,
      this.output,
      this.changed,
      cmd("beliefDiff.refresh", () => this.refresh(true)),
      cmd("beliefDiff.focus", () => vscode.commands.executeCommand("beliefDiff.beliefs.focus")),
      cmd("beliefDiff.check", () => this.check()),
      cmd("beliefDiff.pinBelief", () => this.pinBelief()),
      cmd("beliefDiff.dashboard", () => this.inTerminal(["dashboard"])),
      cmd("beliefDiff.init", () => this.inTerminal(["init"])),
      cmd("beliefDiff.ack", () => this.ack()),
      cmd("beliefDiff.fix", (n?: Node) => this.fix(n, false)),
      cmd("beliefDiff.fixRun", (n?: Node) => this.fix(n, true)),
      cmd("beliefDiff.probe", (n?: Node) => this.probe(n)),
      cmd("beliefDiff.pinTest", (n?: Node) => this.pinTest(n)),
      cmd("beliefDiff.accept", (n?: Node) => this.accept(n)),
      cmd("beliefDiff.open", (file: string, line: number) => this.openAt(file, line)),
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
    void context;
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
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

  private refreshSoon(): void {
    if (this.refreshing || Date.now() < this.quietUntil) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), 700);
  }

  async refresh(loud = false): Promise<void> {
    this.root = this.findRoot();
    if (this.refreshing) return;
    this.refreshing = true;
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
      // Reading the card can touch the store; don't let that trigger another refresh.
      this.quietUntil = Date.now() + 1500;
    }
  }

  private setCard(card: Card | undefined, problem?: string): void {
    this.card = card;
    this.problem = problem;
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
    this.status.text = `$(${card && card.items.length > 0 ? "warning" : "check"}) ${statusText(card)}`;
    this.status.tooltip = card ? headline(card) : problem;
    if (card) this.status.show();
    else this.status.hide();
    this.view.message = card ? headline(card) : undefined;
    this.view.badge = card && card.items.length > 0 ? { value: card.items.length, tooltip: headline(card) } : undefined;
    this.changed.fire(undefined);
  }

  // ---- tree ----

  getChildren(node?: Node): Node[] {
    if (!node) return this.topLevel();
    if (node.type === "group") return node.items.map((item) => ({ type: "belief", item, group: node.key }) as Node);
    if (node.type === "belief") return this.details(node.item);
    return [];
  }

  private topLevel(): Node[] {
    const card = this.card;
    if (!card) {
      // Not set up (or no folder): an empty tree shows the welcome view with its "Run bd init" button.
      if (!this.problem || this.problem.includes("isn't set up") || this.problem.startsWith("Open a folder")) return [];
      return [
        { type: "message", label: this.problem, icon: "error" },
        { type: "message", label: "Retry", icon: "refresh", command: { command: "beliefDiff.refresh", title: "Retry" } },
      ];
    }
    const nodes: Node[] = [];
    if (card.items.length > 0) nodes.push({ type: "group", key: "attention", label: "Broke or weakened", items: card.items });
    if (card.fixed.length > 0) nodes.push({ type: "group", key: "fixed", label: "Fixed since the checkpoint", items: card.fixed });
    if (card.undecided.length > 0) nodes.push({ type: "group", key: "undecided", label: "Not decided", items: card.undecided });
    nodes.push({
      type: "message",
      label: `${card.holds} checked and still hold, ${card.untouched} not touched`,
      icon: "pass-filled",
    });
    nodes.push({ type: "message", label: `${card.changedFiles.length} ${card.changedFiles.length === 1 ? "file" : "files"} changed since ${card.baseline.slice(0, 7)} · ${card.provider}`, icon: "git-compare" });
    return nodes;
  }

  private details(item: CardItem): Node[] {
    const out: Node[] = [];
    const v = item.verdict;
    if (v?.reason) out.push({ type: "detail", label: v.reason, tooltip: v.reason });
    for (const loc of locationsOf(item)) {
      out.push({ type: "detail", label: `${loc.file}:${loc.line}  ${loc.snippet.trim().slice(0, 80)}`, tooltip: loc.snippet, target: loc });
    }
    if (v?.counterexample) out.push({ type: "detail", label: `Example: ${v.counterexample}`, tooltip: v.counterexample });
    if (item.probe?.summary) {
      const probe = item.probe;
      out.push({ type: "detail", label: probe.summary ?? "", tooltip: probe.failure ?? probe.summary, target: { file: probe.path, line: 1 } });
    }
    if (item.note) out.push({ type: "detail", label: item.note });
    return out;
  }

  getTreeItem(node: Node): vscode.TreeItem {
    switch (node.type) {
      case "group": {
        const t = new vscode.TreeItem(`${node.label} (${node.items.length})`, vscode.TreeItemCollapsibleState.Expanded);
        t.iconPath = new vscode.ThemeIcon(GROUP_ICON[node.key]);
        return t;
      }
      case "belief": {
        const item = node.item;
        const t = new vscode.TreeItem(`#${item.id} ${item.text}`, vscode.TreeItemCollapsibleState.Collapsed);
        t.description = item.label ?? item.note ?? "";
        t.tooltip = new vscode.MarkdownString(
          `**${item.label ?? "Belief"} #${item.id}**: ${item.text}\n\n${item.verdict?.reason ?? item.note ?? ""}\n\n_${item.kind}, ${item.criticality}_`,
        );
        const sev = item.verdict?.verdict;
        t.iconPath =
          node.group === "fixed"
            ? new vscode.ThemeIcon("pass", new vscode.ThemeColor("testing.iconPassed"))
            : sev === "broken"
              ? new vscode.ThemeIcon(item.source === "probe" ? "error" : "warning", new vscode.ThemeColor(item.source === "probe" ? "errorForeground" : "list.warningForeground"))
              : sev === "weakened"
                ? new vscode.ThemeIcon("warning", new vscode.ThemeColor("list.warningForeground"))
                : new vscode.ThemeIcon("question");
        t.contextValue = `belief.${node.group}${item.probe ? ".probe" : ""}`;
        const loc = locationsOf(item)[0];
        if (loc) t.command = { command: "beliefDiff.open", title: "Open", arguments: [loc.file, loc.line] };
        return t;
      }
      case "detail": {
        const t = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
        t.tooltip = node.tooltip;
        if (node.target) {
          t.iconPath = new vscode.ThemeIcon("go-to-file");
          t.command = { command: "beliefDiff.open", title: "Open", arguments: [node.target.file, node.target.line] };
        }
        return t;
      }
      case "message": {
        const t = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
        if (node.icon) t.iconPath = new vscode.ThemeIcon(node.icon);
        t.command = node.command;
        return t;
      }
    }
  }

  // ---- actions (all through the bd CLI) ----

  private beliefOf(n?: Node): CardItem | undefined {
    if (n?.type === "belief") return n.item;
    return undefined;
  }

  private async pickBelief(n: Node | undefined, verb: string): Promise<CardItem | undefined> {
    const direct = this.beliefOf(n);
    if (direct) return direct;
    const items = [...(this.card?.items ?? []), ...(this.card?.fixed ?? [])];
    if (items.length === 0) {
      void vscode.window.showInformationMessage("Belief Diff: no broken beliefs on the card.");
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(
      items.map((item) => ({ label: `#${item.id} ${item.text}`, description: item.label, item })),
      { placeHolder: `Which belief do you want to ${verb}?` },
    );
    return pick?.item;
  }

  /** Run bd, show its output in the Belief Diff channel, then refresh. Returns stdout, or undefined on failure. */
  private async run(args: string[], title: string): Promise<string | undefined> {
    const root = this.root ?? this.findRoot();
    if (!root) return undefined;
    this.output.appendLine(`> bd ${args.join(" ")}`);
    try {
      const r = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Belief Diff: ${title}`, cancellable: false },
        (progress) =>
          runBd(this.setting(), args, root, (line) => {
            this.output.appendLine(line);
            if (line.trim()) progress.report({ message: line.trim().slice(0, 120) });
          }),
      );
      if (r.stderr.trim()) this.output.appendLine(r.stderr.trim());
      if (r.code !== 0) {
        const msg = errorLine(r);
        void vscode.window.showErrorMessage(`Belief Diff: ${msg}`, "Show output").then((x) => x && this.output.show());
        return undefined;
      }
      return r.stdout;
    } catch (err) {
      void vscode.window.showErrorMessage(`Belief Diff: ${(err as Error).message}`);
      return undefined;
    } finally {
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

  private async check(): Promise<void> {
    const out = await this.run(["check"], "checking your beliefs (a local model can take a few minutes)");
    if (out !== undefined && this.card) void vscode.window.showInformationMessage(`Belief Diff: ${headline(this.card)}`);
  }

  private async pinBelief(): Promise<void> {
    const text = await vscode.window.showInputBox({
      prompt: "A belief you hold about this code",
      placeHolder: "students can only see their own orders",
    });
    if (!text?.trim()) return;
    const out = await this.run(["pin", text.trim()], "pinning a belief");
    if (out) void vscode.window.showInformationMessage(out.trim().split(/\r?\n/)[0] ?? "Pinned.");
  }

  private async fix(n: Node | undefined, start: boolean): Promise<void> {
    const item = await this.pickBelief(n, "fix");
    if (!item) return;
    if (start) {
      this.inTerminal(["fix", String(item.id), "--run"]);
      return;
    }
    const out = await this.run(["fix", String(item.id)], `writing a repair prompt for #${item.id}`);
    if (out === undefined || !this.root) return;
    const doc = await vscode.workspace.openTextDocument(join(this.root, STORE_DIR, `fix-${item.id}.md`));
    await vscode.window.showTextDocument(doc, { preview: false });
    const choice = await vscode.window.showInformationMessage(
      `Repair prompt for #${item.id} is open. Paste it into your agent, or let Claude Code run it.`,
      "Run with Claude Code",
      "Copy prompt",
    );
    if (choice === "Copy prompt") await vscode.env.clipboard.writeText(doc.getText());
    if (choice === "Run with Claude Code") this.inTerminal(["fix", String(item.id), "--run"]);
  }

  private async probe(n?: Node): Promise<void> {
    const item = await this.pickBelief(n, "re-check with its probe test");
    if (!item) return;
    const root = this.root;
    if (!root) return;
    this.output.appendLine(`> bd probe ${item.id}`);
    try {
      const r = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Belief Diff: running the probe test for #${item.id}` },
        () => runBd(this.setting(), ["probe", String(item.id)], root, (l) => this.output.appendLine(l)),
      );
      // bd probe exits 1 when the belief is still broken: that's an answer, not an error.
      const first = r.stdout.split(/\r?\n/).find((l) => /^(PASS|FAIL)/.test(l));
      if (first?.startsWith("PASS")) {
        const choice = await vscode.window.showInformationMessage(`Belief Diff: ${first}`, "Pin as test");
        if (choice) await this.pinTest({ type: "belief", item, group: "fixed" });
      } else if (first) {
        void vscode.window.showWarningMessage(`Belief Diff: ${first}`, "Show output").then((x) => x && this.output.show());
      } else {
        void vscode.window.showErrorMessage(`Belief Diff: ${errorLine(r)}`);
      }
    } catch (err) {
      void vscode.window.showErrorMessage(`Belief Diff: ${(err as Error).message}`);
    } finally {
      await this.refresh();
    }
  }

  private async pinTest(n?: Node): Promise<void> {
    const item = await this.pickBelief(n, "pin as a test");
    if (!item) return;
    const out = await this.run(["pin", String(item.id)], `saving #${item.id}'s probe as a test`);
    if (out === undefined || !this.root) return;
    const path = pinnedPath(out);
    const warn = /fails on the code right now/.test(out);
    if (path) {
      await vscode.window.showTextDocument(vscode.Uri.file(join(this.root, path)), { preview: false });
      const msg = `Pinned #${item.id} as a test: ${path}. Commit it with your code.`;
      if (warn) void vscode.window.showWarningMessage(`${msg} It fails on the code right now, so fix the belief first.`);
      else void vscode.window.showInformationMessage(msg);
    }
  }

  private async accept(n?: Node): Promise<void> {
    const item = await this.pickBelief(n, "accept");
    if (!item) return;
    const ok = await vscode.window.showWarningMessage(
      `Accept the change? You no longer believe "${item.text}", and #${item.id} is removed.`,
      { modal: true },
      "Accept",
    );
    if (ok !== "Accept") return;
    await this.run(["accept", String(item.id)], `accepting #${item.id}`);
  }

  private async ack(): Promise<void> {
    const ok = await vscode.window.showWarningMessage(
      "Close the card? The code as it is now becomes the new checkpoint.",
      { modal: true },
      "Close card",
    );
    if (ok === "Close card") await this.run(["ack"], "closing the card");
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
    await vscode.window.showTextDocument(vscode.Uri.file(path), { selection: new vscode.Range(pos, pos), preview: true });
  }
}
