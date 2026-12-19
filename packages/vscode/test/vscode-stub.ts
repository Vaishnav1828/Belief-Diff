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
  tree: undefined as any,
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
export const Uri = { file: (fsPath: string) => ({ fsPath, toString: () => fsPath }) };

const disposable = { dispose() {} };
const answer = async () => recorded.answers.shift();

export const languages = {
  createDiagnosticCollection: () => ({
    clear: () => recorded.diagnostics.clear(),
    set: (uri: { fsPath: string }, list: any[]) => recorded.diagnostics.set(uri.fsPath.replace(/\\/g, "/"), list),
    dispose() {},
  }),
};

export const window = {
  createTreeView: (_id: string, opts: { treeDataProvider: unknown }) => {
    recorded.tree = { provider: opts.treeDataProvider, message: undefined, badge: undefined, dispose() {} };
    return recorded.tree;
  },
  createStatusBarItem: () => {
    recorded.status = { text: "", tooltip: "", visible: false, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() {} };
    return recorded.status;
  },
  createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  withProgress: (_o: unknown, task: (p: { report(): void }) => Promise<unknown>) => task({ report() {} }),
  showInformationMessage: (m: string) => (recorded.info.push(m), answer()),
  showWarningMessage: (m: string) => (recorded.warnings.push(m), answer()),
  showErrorMessage: (m: string) => (recorded.errors.push(m), answer()),
  showQuickPick: async (items: any[]) => items[0],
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
  executeCommand: async () => undefined,
};

export const env = {
  clipboard: { writeText: async (t: string) => void (recorded.clipboard = t) },
};
