import type { ToolActivity, ToolState } from "./types";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** IDs only need to be unique within one browser session. */
export function createId(prefix: string): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

  return `${prefix}-${random}`;
}

export interface ToolActivityPatch {
  toolCallId: string;
  toolName?: string;
  state: ToolState;
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

export function upsertToolActivity(
  tools: ToolActivity[],
  patch: ToolActivityPatch,
): ToolActivity[] {
  const index = tools.findIndex(
    (tool) => tool.toolCallId === patch.toolCallId,
  );

  if (index === -1) {
    return [
      ...tools,
      {
        toolCallId: patch.toolCallId,
        toolName: patch.toolName ?? "tool",
        state: patch.state,
        input: patch.input,
        output: patch.output,
        errorText: patch.errorText,
      },
    ];
  }

  return tools.map((tool, toolIndex) => {
    if (toolIndex !== index) {
      return tool;
    }

    const next: ToolActivity = { ...tool, state: patch.state };

    if (patch.toolName) {
      next.toolName = patch.toolName;
    }

    if (patch.input !== undefined) {
      next.input = patch.input;
    }

    if (patch.output !== undefined) {
      next.output = patch.output;
    }

    if (patch.errorText !== undefined) {
      next.errorText = patch.errorText;
    }

    return next;
  });
}

const TOOL_LABELS: Record<string, string> = {
  getDevicesOverview: "Checked device overview",
  getLatestTelemetry: "Read latest telemetry",
  getHistoricalSummary: "Checked historical trends",
  getRecentAlerts: "Checked recent alerts",
  exportFarmReportExcel: "Prepared Excel report",
  exportFarmReportPdf: "Prepared PDF report",
  prepareDeviceCommand: "Prepared device command",
  confirmAndExecuteDeviceCommand: "Executed device command",
};

export function toolLabel(toolName: string): string {
  return TOOL_LABELS[toolName] ?? toolName;
}

export function isToolRunning(state: ToolState): boolean {
  return state === "input-streaming" || state === "input-available";
}
