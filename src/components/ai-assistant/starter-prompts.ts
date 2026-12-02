export interface StarterPrompt {
  label: string;
  description: string;
  prompt: string;
}

export const STARTER_PROMPTS: StarterPrompt[] = [
  {
    label: "Device status",
    description: "Online, offline, or stale",
    prompt:
      "Which devices on my farms are online, offline, or stale right now? List each device with its farm, type, and current runtime state.",
  },
  {
    label: "Latest telemetry",
    description: "Readings and soil moisture",
    prompt:
      "Show the latest cached telemetry for my devices, including soil moisture percentage where available and the observation time for each reading.",
  },
  {
    label: "Recent alerts",
    description: "What needs attention",
    prompt:
      "What alerts need my attention right now? Check offline or stale devices, rain detection, and soil moisture below 30%.",
  },
  {
    label: "Control a pump",
    description: "Prepare with confirmation",
    prompt:
      "I want to control a pump or valve. List the controllable devices and their current state, then help me prepare an ON or OFF command. Do not execute anything yet.",
  },
];
