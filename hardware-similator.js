async function main() {
  await import("dotenv/config");
  const { default: mqtt } = await import("mqtt");

  const requiredEnv = [
    "MQTT_BROKER_URL",
    "FARM_ID",
    "DEVICE_ID",
    "PUMP_DEVICE_ID",
    "VALVE_1_DEVICE_ID",
    "VALVE_2_DEVICE_ID",
    "RAIN_DEVICE_ID",
  ];

  for (const name of requiredEnv) {
    if (!process.env[name]) {
      throw new Error(`${name} is required`);
    }
  }

  const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
  const TWENTY_HOURS_MS = 20 * 60 * 60 * 1000;
  const THIRTY_MINUTES_MS = 30 * 60 * 1000;

  const brokerUrl = process.env.MQTT_BROKER_URL;
  const farmId = process.env.FARM_ID;
  const sensorId = process.env.DEVICE_ID;
  const pumpId = process.env.PUMP_DEVICE_ID;
  const valve1Id = process.env.VALVE_1_DEVICE_ID;
  const valve2Id = process.env.VALVE_2_DEVICE_ID;
  const rainId = process.env.RAIN_DEVICE_ID;
  const intervalMs = Number(process.env.INTERVAL_MS ?? "1000");

  const telemetryTopic = `farm/${farmId}/device/${sensorId}/telemetry`;
  const statusTopic = (deviceId) => `farm/${farmId}/device/${deviceId}/status`;
  const commandWildcardTopic = `farm/${farmId}/device/+/command`;

  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new Error("INTERVAL_MS must be a positive number");
  }

  let stopped = false;
  let moistureTimer = null;
  let irrigationInterval = null;
  let rainInterval = null;

  const delayTimers = new Set();
  const scheduledShutoffTimers = new Map(); // deviceId -> timeoutId
  const manualOverrideDevices = new Set(); // devices manually toggled during active cycle

  const deviceState = {
    [pumpId]: { state: "ONLINE", pumpOn: false },
    [valve1Id]: { state: "ONLINE", valveOpen: false },
    [valve2Id]: { state: "ONLINE", valveOpen: false },
    [rainId]: { state: "STALE" },
  };

  console.log(`connecting to ${brokerUrl}`);

  const client = mqtt.connect(brokerUrl, {
    ...(process.env.MQTT_USERNAME
      ? { username: process.env.MQTT_USERNAME }
      : {}),
    ...(process.env.MQTT_PASSWORD
      ? { password: process.env.MQTT_PASSWORD }
      : {}),
    connectTimeout: 30_000,
    reconnectPeriod: 2_000,
    clean: true,
  });

  function clearScheduledShutoff(deviceId) {
    const existing = scheduledShutoffTimers.get(deviceId);
    if (existing) {
      clearTimeout(existing);
      scheduledShutoffTimers.delete(deviceId);
    }
  }

  function clearAllScheduledShutoffs() {
    for (const timer of scheduledShutoffTimers.values()) {
      clearTimeout(timer);
    }
    scheduledShutoffTimers.clear();
  }

  const stop = () => {
    stopped = true;
    if (moistureTimer) {
      clearInterval(moistureTimer);
    }
    if (irrigationInterval) {
      clearInterval(irrigationInterval);
    }
    if (rainInterval) {
      clearInterval(rainInterval);
    }
    clearAllScheduledShutoffs();
    for (const delayTimer of delayTimers) {
      clearTimeout(delayTimer);
    }
    delayTimers.clear();
    client.end(true);
    console.log("sensor simulator stopped");
    process.exit(0);
  };

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  await new Promise((resolve, reject) => {
    const onConnect = () => {
      client.off("error", onError);
      console.log("sensor connected");
      resolve();
    };
    const onError = (error) => {
      client.off("connect", onConnect);
      reject(error);
    };

    client.once("connect", onConnect);
    client.once("error", onError);
  });

  client.on("reconnect", () => {
    console.log("sensor reconnecting...");
  });

  function publish(topic, payload, label) {
    client.publish(topic, JSON.stringify(payload), { qos: 1 }, (error) => {
      if (error) {
        console.error(`${label} publish failed: ${error.message}`);
      }
    });
    console.log(`${new Date().toISOString()} ${label} SENT -> ${topic}`);
  }

  function sendMoisture(value) {
    return publish(telemetryTopic, { moisture: value }, `moisture ${value}%`);
  }

  function sendStatus(deviceId, payload, label) {
    deviceState[deviceId] = { ...deviceState[deviceId], ...payload };
    return publish(statusTopic(deviceId), deviceState[deviceId], label);
  }

  function delay(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        delayTimers.delete(timer);
        if (!stopped) {
          resolve();
        }
      }, ms);
      delayTimers.add(timer);
    });
  }

  function scheduleAutoOff(deviceId, delayMs, offPayload, label) {
    clearScheduledShutoff(deviceId);
    const timer = setTimeout(() => {
      scheduledShutoffTimers.delete(deviceId);
      if (stopped) return;
      if (manualOverrideDevices.has(deviceId)) {
        console.log(
          `${new Date().toISOString()} skipped auto-OFF for ${deviceId} (manual override active)`
        );
        return;
      }
      sendStatus(deviceId, offPayload, label);
    }, delayMs);

    scheduledShutoffTimers.set(deviceId, timer);
  }

  async function runIrrigationCycle() {
    if (stopped) return;

    // Reset manual overrides at the start of a new 5-hour cycle
    manualOverrideDevices.clear();
    clearAllScheduledShutoffs();

    console.log(`${new Date().toISOString()} starting 5-hour irrigation cycle`);

    // 0s: Pump ON, auto-OFF after 30 minutes
    sendStatus(pumpId, { state: "ONLINE", pumpOn: true }, "pump ON (auto)");
    scheduleAutoOff(
      pumpId,
      THIRTY_MINUTES_MS,
      { state: "ONLINE", pumpOn: false },
      "pump OFF (auto 30m)"
    );

    await delay(5_000);
    if (stopped) return;

    // +5s: Valve 2 ON, auto-OFF 30 minutes after cycle start
    sendStatus(
      valve2Id,
      { state: "ONLINE", valveOpen: true },
      "valve 2 ON (auto)"
    );
    scheduleAutoOff(
      valve2Id,
      THIRTY_MINUTES_MS - 5_000,
      { state: "ONLINE", valveOpen: false },
      "valve 2 OFF (auto 30m)"
    );

    await delay(5_000);
    if (stopped) return;

    // +5s (10s total): Valve 1 ON, auto-OFF 30 minutes after cycle start
    sendStatus(
      valve1Id,
      { state: "ONLINE", valveOpen: true },
      "valve 1 ON (auto)"
    );
    scheduleAutoOff(
      valve1Id,
      THIRTY_MINUTES_MS - 10_000,
      { state: "ONLINE", valveOpen: false },
      "valve 1 OFF (auto 30m)"
    );
  }

  async function runRainCycle() {
    if (stopped) return;
    if (manualOverrideDevices.has(rainId)) {
      console.log(
        `${new Date().toISOString()} skipped rain cycle (manual override active)`
      );
      return;
    }

    sendStatus(rainId, { state: "RAINING" }, "rain RAINING (auto 20h)");
    await delay(15_000);
    if (stopped || manualOverrideDevices.has(rainId)) return;
    sendStatus(rainId, { state: "STALE" }, "rain STALE (auto)");
  }

  function parseDesiredOnState(rawPayload) {
    if (typeof rawPayload === "boolean") return rawPayload;
    if (typeof rawPayload === "string") {
      const normalized = rawPayload.trim().toLowerCase();
      if (["on", "true", "1", "open", "start"].includes(normalized))
        return true;
      if (["off", "false", "0", "close", "stop"].includes(normalized))
        return false;
    }
    if (rawPayload && typeof rawPayload === "object") {
      if (typeof rawPayload.pumpOn === "boolean") return rawPayload.pumpOn;
      if (typeof rawPayload.valveOpen === "boolean")
        return rawPayload.valveOpen;
      if (typeof rawPayload.on === "boolean") return rawPayload.on;
      if (typeof rawPayload.enabled === "boolean") return rawPayload.enabled;

      const action = String(
        rawPayload.command ?? rawPayload.action ?? rawPayload.state ?? ""
      )
        .trim()
        .toLowerCase();

      if (["on", "true", "1", "open", "start"].includes(action)) return true;
      if (["off", "false", "0", "close", "stop"].includes(action)) return false;
    }
    return null;
  }

  function handleDeviceCommand(deviceId, rawMessage) {
    let parsed = rawMessage.toString("utf8").trim();
    try {
      parsed = JSON.parse(parsed);
    } catch {
      // Plain string payload like "ON" or "OFF" is also supported
    }

    const desiredOn = parseDesiredOnState(parsed);
    if (desiredOn === null) {
      console.warn(
        `${new Date().toISOString()} ignored unknown command payload for ${deviceId}: ${rawMessage.toString(
          "utf8"
        )}`
      );
      return;
    }

    // Mark device as manually controlled so scheduled auto-OFF doesn't override it
    manualOverrideDevices.add(deviceId);
    clearScheduledShutoff(deviceId);

    if (deviceId === pumpId) {
      sendStatus(
        pumpId,
        { state: "ONLINE", pumpOn: desiredOn },
        `pump ${desiredOn ? "ON" : "OFF"} (manual)`
      );
    } else if (deviceId === valve1Id) {
      sendStatus(
        valve1Id,
        { state: "ONLINE", valveOpen: desiredOn },
        `valve 1 ${desiredOn ? "ON" : "OFF"} (manual)`
      );
    } else if (deviceId === valve2Id) {
      sendStatus(
        valve2Id,
        { state: "ONLINE", valveOpen: desiredOn },
        `valve 2 ${desiredOn ? "ON" : "OFF"} (manual)`
      );
    } else if (deviceId === rainId) {
      sendStatus(
        rainId,
        { state: desiredOn ? "RAINING" : "STALE" },
        `rain ${desiredOn ? "RAINING" : "STALE"} (manual)`
      );
    }
  }

  client.subscribe(commandWildcardTopic, { qos: 1 }, (error) => {
    if (error) {
      console.error(
        `failed to subscribe to ${commandWildcardTopic}: ${error.message}`
      );
    } else {
      console.log(`subscribed to commands: ${commandWildcardTopic}`);
    }
  });

  client.on("message", (topic, message) => {
    // Expected topic format: farm/<farmId>/device/<deviceId>/command
    const parts = topic.split("/");
    if (
      parts.length === 5 &&
      parts[0] === "farm" &&
      parts[1] === farmId &&
      parts[2] === "device" &&
      parts[4] === "command"
    ) {
      const targetDeviceId = parts[3];
      handleDeviceCommand(targetDeviceId, message);
    }
  });

  // Moisture telemetry loop
  let moisture = 50;
  sendMoisture(moisture);
  moistureTimer = setInterval(() => {
    if (stopped) return;
    moisture = Math.min(
      100,
      Math.max(0, moisture + (Math.random() < 0.5 ? -1 : 1))
    );
    sendMoisture(moisture);
  }, intervalMs);

  // Run first irrigation cycle immediately, then repeat every 5 hours
  void runIrrigationCycle();
  irrigationInterval = setInterval(() => {
    void runIrrigationCycle();
  }, FIVE_HOURS_MS);

  // Run rain sensor check every 20 hours (change to `void runRainCycle()` first if you want it immediately at startup too)
  rainInterval = setInterval(() => {
    void runRainCycle();
  }, TWENTY_HOURS_MS);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
