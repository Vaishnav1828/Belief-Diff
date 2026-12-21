/** Just enough of the `vscode` API to activate the extension under vitest. Records what the extension does. */

export const recorded = {
  commands: new Map<string, (...args: any[]) => unknown>(),
  diagnostics: new Map<string, any[]>(),
  info: [] as string[],
  warnings: [] as string[],
  errors: [] as string[],
  opened: [] as string[],
  terminalLines: [] as string[],
  answers: [] as (string | undefined)[],
  webviews: [] as any[],
  threads: [] as any[],
  decorations: new Map<any, any[]>(),
  editors: [] as any[],
  quickPick: undefined as undefined | ((items: any[]) => any),
  executed: [] as any[][],
  allCommands: [] as string[],
  status: undefined as any,
  config: {} as Record<string, unknown>,
  folders: [] as { uri: { fsPath: string } }[],
  clipboard: "",
};

export class EventEmitter<T> {
  private listeners: ((e: T) => void)[] = [];
  event = (l: (e: T) => void) => {
    this.listeners.push(l);
    return { dispose() {} };
  };
  fire(e: T) {
    for (const l of this.listeners) l(e);
  }
  dispose() {}
}

export class TreeItem {
  description?: string;
  tooltip?: unknown;
  iconPath?: unknown;
  command?: unknown;
  contextValue?: string;
  constructor(public label: string, public collapsibleState?: number) {}
}
export class ThemeIcon {
  constructor(public id: string, public color?: unknown) {}
}
export class ThemeColor {
  constructor(public id: string) {}
}
export class MarkdownString {
  constructor(public value: string) {}
}
export class Position {
  constructor(public line: number, public character: number) {}
}
export class Range {
  constructor(public startLine: any, public startChar: any, public endLine?: number, public endChar?: number) {}
}
export class Diagnostic {
  source?: string;
  code?: string;
  constructor(public range: Range, public message: string, public severity: number) {}
}
export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 };
export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
export const StatusBarAlignment = { Left: 1, Right: 2 };
export const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 };
const uri = (fsPath: string) => ({ fsPath, toString: () => fsPath });
export const Uri = { file: uri, joinPath: (base: { fsPath: string }, ...parts: string[]) => uri([base.fsPath, ...parts].join("/")) };
export const CommentMode = { Editing: 0, Preview: 1 };
export const CommentThreadCollapsibleState = { Collapsed: 0, Expanded: 1 };
export const CommentThreadState = { Unresolved: 0, Resolved: 1 };
export const comments = {
  createCommentController: () => ({
    createCommentThread: (uri: { fsPath: string }, range: unknown, list: unknown[]) => {
      const thread: any = { uri, range, comments: list, disposed: false, dispose() { thread.disposed = true; } };
      recorded.threads.push(thread);
      return thread;
    },
    dispose() {},
  }),
};
export const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2 };
export const OverviewRulerLane = { Left: 1, Center: 2, Right: 4, Full: 7 };
export class CodeLens {
  constructor(public range: Range, public command?: { title: string; command: string; arguments?: unknown[] }) {}
}

export function fakeWebview() {
  const w = {
    html: "",
    options: {},
    cspSource: "vscode-resource:",
    posted: [] as any[],
    handler: undefined as undefined | ((m: unknown) => unknown),
    asWebviewUri: (u: { fsPath: string }) => u,
    postMessage: async (m: unknown) => (w.posted.push(m), true),
    onDidReceiveMessage: (h: (m: unknown) => unknown) => ((w.handler = h), disposable),
  };
  recorded.webviews.push(w);
  return w;
}

const disposable = { dispose() {} };
const answer = async () => recorded.answers.shift();

export const languages = {
  registerCodeLensProvider: () => disposable,
  createDiagnosticCollection: () => ({
    clear: () => recorded.diagnostics.clear(),
    set: (uri: { fsPath: string }, list: any[]) => recorded.diagnostics.set(uri.fsPath.replace(/\\/g, "/"), list),
    dispose() {},
  }),
};

export const window = {
  get visibleTextEditors() {
    return recorded.editors;
  },
  onDidChangeVisibleTextEditors: () => disposable,
  createTextEditorDecorationType: (opts: unknown) => ({ opts, dispose() {} }),
  registerWebviewViewProvider: () => disposable,
  createWebviewPanel: () => {
    const webview = fakeWebview();
    return { webview, iconPath: undefined, reveal() {}, onDidDispose: () => disposable, dispose() {} };
  },
  createStatusBarItem: () => {
    recorded.status = { text: "", tooltip: "", backgroundColor: undefined, visible: false, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() {} };
    return recorded.status;
  },
  createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  withProgress: (_o: unknown, task: (p: { report(): void }) => Promise<unknown>) => task({ report() {} }),
  showInformationMessage: (m: string) => (recorded.info.push(m), answer()),
  showWarningMessage: (m: string) => (recorded.warnings.push(m), answer()),
  showErrorMessage: (m: string) => (recorded.errors.push(m), answer()),
  showQuickPick: async (items: any[]) => (recorded.quickPick ? recorded.quickPick(items) : items[0]),
  showInputBox: answer,
  showTextDocument: async (doc: any) => {
    recorded.opened.push(String(doc.fsPath ?? doc.uri?.fsPath ?? doc));
    return {};
  },
  createTerminal: () => ({ show() {}, sendText: (t: string) => recorded.terminalLines.push(t), dispose() {} }),
  onDidCloseTerminal: () => disposable,
};

export const workspace = {
  get workspaceFolders() {
    return recorded.folders;
  },
  getConfiguration: () => ({ get: (key: string, fallback: unknown) => (key in recorded.config ? recorded.config[key] : fallback) }),
  onDidChangeWorkspaceFolders: () => disposable,
  onDidChangeConfiguration: () => disposable,
  createFileSystemWatcher: () => ({ onDidChange: () => disposable, onDidCreate: () => disposable, onDidDelete: () => disposable, dispose() {} }),
  openTextDocument: async (path: string) => ({ uri: { fsPath: path }, getText: () => "" }),
};

export const commands = {
  registerCommand: (id: string, fn: (...args: any[]) => unknown) => {
    recorded.commands.set(id, fn);
    return disposable;
  },
  executeCommand: async (...args: any[]) => void recorded.executed.push(args),
  getCommands: async () => recorded.allCommands,
};

export const env = {
  clipboard: { writeText: async (t: string) => void (recorded.clipboard = t) },
};
