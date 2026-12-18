import type {
  CrystalDb,
  FontMode,
  ReadingWidth,
  ThemeMode,
  UiMode,
} from '@/domain/types';
import type {
  DesktopRightDock,
  EditorMode,
  OpenViewOptions,
  SettingsSection,
  WorkspaceRoute,
} from '@/app/store';

export interface McpConfig {
  enabled: boolean;
  port: number;
  authToken: string;
}

export interface McpStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  endpoint: string;
  authRequired: boolean;
  authToken: string;
  activeSessions: number;
  totalCalls: number;
  lastError: string | null;
  frontendReady: boolean;
}

export interface McpCallLog {
  id: number;
  timestamp: number;
  method: string;
  toolName: string | null;
  ok: boolean;
  durationMs: number;
  summary: string;
}

export interface McpBridgeRequest {
  requestId: string;
  method: string;
  params: Record<string, unknown>;
}

export interface McpBridgeResponse {
  requestId: string;
  ok: boolean;
  result?: unknown;
  errorCode?: number;
  errorMessage?: string;
  summary?: string;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpUiSnapshot {
  route: WorkspaceRoute;
  editorCardId: string | null;
  peekCardId: string | null;
  editorMode: EditorMode;
  selectedCardIds: string[];
  desktopSidebarOpen: boolean;
  desktopRightDock: DesktopRightDock;
  searchOpen: boolean;
  captureSheetOpen: boolean;
  settingsOpen: boolean;
  storageKind: string;
  vaultPath: string | null;
  activePdfPage: number | null;
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  themeMode: ThemeMode;
  fontMode: FontMode;
  readingWidth: ReadingWidth;
  uiMode: UiMode;
}

export interface McpUiController {
  navigate(route: WorkspaceRoute, options?: { openViewOptions?: OpenViewOptions }): void;
  openEditor(cardId: string, mode?: EditorMode, options?: { focusBlockId?: string }): void;
  closeEditor(): void;
  openSettings(section?: SettingsSection): void;
  closeSettings(): void;
  openSearch(): void;
  closeSearch(): void;
  setCaptureSheetOpen(open: boolean): void;
  setDesktopSidebarOpen(open: boolean): void;
  setDesktopRightDock(mode: DesktopRightDock): void;
  setThemeMode(mode: ThemeMode): void;
  setFontMode(mode: FontMode): void;
  setReadingWidth(width: ReadingWidth): void;
  setUiMode(mode: UiMode): void;
  setSelectedCards(cardIds: string[]): void;
  clearSelection(): void;
  showToast(message: string): void;
  undo(): void;
  redo(): void;
  focusWindow?(): Promise<void> | void;
  importMarkdown?(markdown: string, fileName?: string): number;
  syncWebDav?(): Promise<boolean>;
  getPdfTextPages?(assetId: string): Promise<string[] | null>;
}

export interface McpHost {
  getDb(): CrystalDb;
  commitDb(db: CrystalDb, pushHistory?: boolean): void;
  getUiState(): McpUiSnapshot;
  ui: McpUiController;
}

export interface McpDispatchOutcome {
  ok: boolean;
  result?: unknown;
  errorCode?: number;
  errorMessage?: string;
  summary?: string;
}
