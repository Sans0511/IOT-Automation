/**
 * Shared client-facing error copy.
 *
 * Keeping this pure makes the English/Tamil messages consistent across the
 * login form, the dashboard controls, and Farm Copilot, and lets the mappings
 * be covered by fast unit tests.
 */

import { RequestTimeoutError } from "./client-request";
import { formatIndiaDateTime } from "./datetime";

export interface ClientErrorNotice {
  message: string;
  hint: string;
  retryable: boolean;
}

const RETRY_HINT_TA = "சிறிது நேரம் கழித்து மீண்டும் முயற்சிக்கவும்.";
const CONNECTION_HINT_TA = "இணைப்பைச் சரிபார்த்து மீண்டும் முயற்சிக்கவும்.";

export function formatResetTime(value: string | null): string | null {
  if (!value) {
    return null;
  }

  const formatted = formatIndiaDateTime(value);
  return formatted === "—" ? null : formatted;
}

export function describeNetworkFailure(error?: unknown): ClientErrorNotice {
  if (error instanceof RequestTimeoutError) {
    return {
      message: "The request took too long.",
      hint: `Check your connection and try again. / ${CONNECTION_HINT_TA}`,
      retryable: true,
    };
  }

  return {
    message: "Unable to reach the server.",
    hint: `Check your connection and try again. / ${CONNECTION_HINT_TA}`,
    retryable: true,
  };
}

/**
 * Maps an assistant HTTP failure to the copy shown above the chat composer.
 */
export function describeAssistantFailure(
  status: number,
  serverMessage: string | null,
  resetAt: string | null = null,
): ClientErrorNotice {
  if (status === 401) {
    return {
      message: "Your session expired.",
      hint: "Sign in again, then reopen Farm Copilot.",
      retryable: false,
    };
  }

  if (status === 429) {
    const formattedReset = formatResetTime(resetAt);

    return {
      message: "Daily AI request limit reached.",
      hint: formattedReset
        ? `Your quota resets at ${formattedReset}.`
        : "Try again after the daily reset.",
      retryable: false,
    };
  }

  if (status === 503) {
    return {
      message: "The AI assistant is not configured.",
      hint:
        serverMessage ??
        "Add AI_API_KEY to the server environment and restart the app.",
      retryable: false,
    };
  }

  if (status === 502 || status === 504) {
    return {
      message: "The AI assistant is temporarily unavailable.",
      hint: `The server is not ready right now. ${RETRY_HINT_TA}`,
      retryable: true,
    };
  }

  if (status === 400) {
    return {
      message: "The assistant could not accept that request.",
      hint: serverMessage ?? "Try rewording your message.",
      retryable: true,
    };
  }

  return {
    message: "The assistant is unavailable right now.",
    hint: serverMessage ?? `Request failed with status ${status}.`,
    retryable: true,
  };
}

/**
 * Maps a device command failure. Safety blockers arrive as `409` with a
 * server-provided explanation, so that message wins over the generic copy.
 */
export function describeDeviceCommandFailure(
  status: number,
  serverMessage: string | null,
): ClientErrorNotice {
  if (status === 401) {
    return {
      message: "Your session expired.",
      hint: "Sign in again to control devices. / மீண்டும் உள்நுழையவும்.",
      retryable: false,
    };
  }

  if (status === 403) {
    return {
      message: "You do not have permission to control this device.",
      hint:
        "Ask an administrator for access. / இந்தச் சாதனத்தைக் கட்டுப்படுத்த அனுமதி இல்லை.",
      retryable: false,
    };
  }

  if (status === 404) {
    return {
      message: "This device could not be found.",
      hint: "Refresh the dashboard and try again.",
      retryable: true,
    };
  }

  if (status === 409) {
    return {
      message: "The command was blocked by a safety check.",
      hint:
        serverMessage ??
        `Review the safety warnings and try again. / ${RETRY_HINT_TA}`,
      retryable: true,
    };
  }

  if (status === 429) {
    return {
      message: "Too many commands were sent.",
      hint: serverMessage
        ? `${serverMessage} / ${RETRY_HINT_TA}`
        : `Wait a moment before trying again. / ${RETRY_HINT_TA}`,
      retryable: true,
    };
  }

  if (status === 502 || status === 503 || status === 504) {
    return {
      message: "Device control is temporarily unavailable.",
      hint: `MQTT or the status cache may be degraded. Try again shortly. / ${RETRY_HINT_TA}`,
      retryable: true,
    };
  }

  if (status >= 500) {
    return {
      message: "The server could not send the command.",
      hint: `Try again shortly. / ${RETRY_HINT_TA}`,
      retryable: true,
    };
  }

  return {
    message: "The command could not be sent.",
    hint: serverMessage ?? "Check the device and try again.",
    retryable: true,
  };
}

export function describeLoginFailure(
  status: number,
  serverMessage: string | null,
): ClientErrorNotice {
  if (status === 400) {
    return {
      message: "Enter a valid email address and password.",
      hint: serverMessage ?? "Check the form and try again.",
      retryable: true,
    };
  }

  if (status === 401) {
    return {
      message: "Invalid email or password.",
      hint:
        "Check your credentials and try again. / மின்னஞ்சல் அல்லது கடவுச்சொல்லைச் சரிபார்க்கவும்.",
      retryable: true,
    };
  }

  if (status === 429) {
    return {
      message: "Too many sign-in attempts.",
      hint: `Wait a moment before trying again. / ${RETRY_HINT_TA}`,
      retryable: true,
    };
  }

  if (status === 502 || status === 503 || status === 504) {
    return {
      message: "Sign-in is temporarily unavailable.",
      hint: `The server is not ready right now. / ${RETRY_HINT_TA}`,
      retryable: true,
    };
  }

  return {
    message: "Unable to sign in right now.",
    hint: `Try again shortly. / ${RETRY_HINT_TA}`,
    retryable: true,
  };
}

/**
 * Maps an admin CRUD failure (farms, users, layouts) to friendly copy.
 * Admin actions are user-initiated, so nothing retries automatically.
 */
export function describeAdminFailure(
  status: number,
  serverMessage: string | null,
): ClientErrorNotice {
  if (status === 401) {
    return {
      message: "Your session expired.",
      hint: "Sign in again to continue. / மீண்டும் உள்நுழையவும்.",
      retryable: false,
    };
  }

  if (status === 403) {
    return {
      message: "You do not have permission to do that.",
      hint:
        "Ask an administrator for access. / இந்தச் செயலுக்கு அனுமதி இல்லை.",
      retryable: false,
    };
  }

  if (status === 404) {
    return {
      message: "That record could not be found.",
      hint: "Refresh the page and try again.",
      retryable: true,
    };
  }

  if (status === 409) {
    return {
      message: "That change conflicts with existing data.",
      hint: serverMessage ?? "Refresh the page and try again.",
      retryable: true,
    };
  }

  if (status === 429) {
    return {
      message: "Too many requests.",
      hint: `Wait a moment before trying again. / ${RETRY_HINT_TA}`,
      retryable: true,
    };
  }

  if (status === 502 || status === 503 || status === 504) {
    return {
      message: "The server is temporarily unavailable.",
      hint: `Your changes were not saved. Try again shortly. / ${RETRY_HINT_TA}`,
      retryable: true,
    };
  }

  if (status >= 500) {
    return {
      message: "The server could not save that change.",
      hint: `Try again shortly. / ${RETRY_HINT_TA}`,
      retryable: true,
    };
  }

  return {
    message: "The request could not be completed.",
    hint: serverMessage ?? "Check the form and try again.",
    retryable: true,
  };
}
