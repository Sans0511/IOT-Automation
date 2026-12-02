import "dotenv/config";

import type { Device, Prisma } from "@prisma/client";
import { prisma } from "../src/lib/prisma";

/**
 * Seeds demo history for the Copilot trend tools.
 *
 * Usage:
 *   npm run seed:history            # 100 telemetry + 100 status records
 *   npm run seed:history -- --clean # remove only records created by this script
 *
 * Set SEED_FARM_ID to target a specific farm; otherwise the oldest farm with
 * devices is used. Every seeded payload contains `__seedHistory: true`, so
 * cleanup never touches real MQTT history.
 */

const SEED_MARKER = "__seedHistory";
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const SPAN_MS = 7 * DAY_MS;
const TELEMETRY_TARGET = 100;
const STATUS_TARGET = 100;
const TELEMETRY_COLLECTION = "TelemetryRecord";
const STATUS_COLLECTION = "DeviceStatusRecord";

const PUMP_TYPES = new Set(["PUMP", "MOTOR_PUMP"]);
const VALVE_TYPES = new Set(["VALVE", "SOLENOID_VALVE"]);

interface RawDeleteResult {
  n?: number;
}

interface RawCountResult {
  n?: number;
}

function log(message: string): void {
  console.log(message);
}

function isPump(device: Device): boolean {
  return PUMP_TYPES.has(device.type);
}

function isValve(device: Device): boolean {
  return VALVE_TYPES.has(device.type);
}

async function deleteSeededRecords(collection: string): Promise<number> {
  const result = (await prisma.$runCommandRaw({
    delete: collection,
    deletes: [{ q: { [`payload.${SEED_MARKER}`]: true }, limit: 0 }],
  })) as RawDeleteResult;

  return result.n ?? 0;
}

async function countSeededRecords(collection: string): Promise<number> {
  const result = (await prisma.$runCommandRaw({
    count: collection,
    query: { [`payload.${SEED_MARKER}`]: true },
  })) as RawCountResult;

  return result.n ?? 0;
}

async function resolveFarm() {
  const requested = process.env.SEED_FARM_ID?.trim();

  if (requested) {
    const farm = await prisma.farm.findUnique({
      where: { id: requested },
      include: { devices: true },
    });

    if (!farm) {
      throw new Error(`SEED_FARM_ID ${requested} was not found`);
    }

    return farm;
  }

  const farm = await prisma.farm.findFirst({
    where: { devices: { some: {} } },
    include: { devices: true },
    orderBy: { createdAt: "asc" },
  });

  if (!farm) {
    throw new Error("No farm with devices found. Create a farm first.");
  }

  return farm;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function buildTelemetry(
  farmId: string,
  devices: Device[],
  now: number,
): Prisma.TelemetryRecordCreateManyInput[] {
  const moistureSensors = devices.filter(
    (device) => device.type === "MOISTURE_SENSOR",
  );
  const rainSensor =
    devices.find((device) => device.type === "RAIN_DETECTION") ?? null;
  const numericDevices =
    moistureSensors.length > 0
      ? moistureSensors
      : devices.filter((device) => device.id !== rainSensor?.id);

  if (numericDevices.length === 0) {
    throw new Error("No device is available for numeric telemetry");
  }

  const windowStart = now - SPAN_MS;
  const rows: Prisma.TelemetryRecordCreateManyInput[] = [];
  const moistureCount = rainSensor ? 80 : TELEMETRY_TARGET;

  const usableSpan = SPAN_MS - 2 * HOUR_MS;

  for (let index = 0; index < moistureCount; index += 1) {
    const offset =
      HOUR_MS + Math.round((index / moistureCount) * usableSpan);
    const receivedAt = new Date(windowStart + offset);
    const device = numericDevices[index % numericDevices.length];
    const moisture = Math.max(
      5,
      Math.min(
        95,
        Math.round(30 + (index / moistureCount) * 25 + ((index * 7) % 11) - 5),
      ),
    );
    const temperature = roundTo(
      22 + 8 * Math.sin((offset / DAY_MS) * 2 * Math.PI - Math.PI / 2),
      1,
    );

    rows.push({
      farmId,
      deviceId: device.id,
      receivedAt,
      payload: {
        [SEED_MARKER]: true,
        moisture,
        temperature,
      },
    });
  }

  if (rainSensor) {
    const rainEvents = [
      { start: now - 5.5 * DAY_MS, minutes: 90 },
      { start: now - 2.2 * DAY_MS, minutes: 45 },
      { start: now - 6 * HOUR_MS, minutes: 30 },
    ];
    const pushRain = (timestamp: number, raining: boolean) => {
      rows.push({
        farmId,
        deviceId: rainSensor.id,
        receivedAt: new Date(timestamp),
        payload: { [SEED_MARKER]: true, raining },
      });
    };

    for (const event of rainEvents) {
      const durationMs = event.minutes * 60_000;
      pushRain(event.start - 10 * 60_000, false);
      pushRain(event.start, true);
      pushRain(event.start + Math.round(durationMs / 2), true);
      pushRain(event.start + durationMs, false);
    }

    // Dry samples chosen to sit outside every rain event window.
    for (const hoursAgo of [167, 160, 150, 120, 100, 72, 36, 20]) {
      pushRain(now - hoursAgo * HOUR_MS, false);
    }
  }

  rows.sort(
    (left, right) =>
      new Date(left.receivedAt).getTime() - new Date(right.receivedAt).getTime(),
  );

  return rows;
}

function buildStatus(
  farmId: string,
  devices: Device[],
  now: number,
): Prisma.DeviceStatusRecordCreateManyInput[] {
  const actuators = devices.filter(
    (device) => isPump(device) || isValve(device),
  );

  if (actuators.length === 0) {
    throw new Error("No pump or valve device is available for status history");
  }

  const pump = actuators.find(isPump) ?? null;
  const valves = actuators.filter(isValve);
  const cycleCount = STATUS_TARGET / 2;
  const targets: Array<{ device: Device; target: number }> = [];

  if (pump) {
    targets.push({ device: pump, target: 20 });
  }

  const valveTargets = cycleCount - (pump ? 20 : 0);

  if (valves.length > 0) {
    const base = Math.floor(valveTargets / valves.length);
    let remainder = valveTargets % valves.length;

    for (const valve of valves) {
      const bonus = remainder > 0 ? 1 : 0;
      remainder = Math.max(0, remainder - 1);
      targets.push({ device: valve, target: base + bonus });
    }
  } else if (targets.length > 0) {
    targets[0].target += valveTargets;
  }

  // Weighted round-robin spreads each device's cycles across the whole week,
  // so the pump has runs today and not only at the start of the window.
  const assignedCount = new Map<Device, number>(
    targets.map((entry) => [entry.device, 0]),
  );
  const assignment: Device[] = [];

  for (let slot = 0; slot < cycleCount; slot += 1) {
    let selected = targets[0];
    let selectedRatio = Number.POSITIVE_INFINITY;

    for (const candidate of targets) {
      const ratio =
        (assignedCount.get(candidate.device) ?? 0) / candidate.target;

      if (ratio < selectedRatio - 1e-9) {
        selected = candidate;
        selectedRatio = ratio;
      }
    }

    assignment.push(selected.device);
    assignedCount.set(
      selected.device,
      (assignedCount.get(selected.device) ?? 0) + 1,
    );
  }

  const windowStart = now - SPAN_MS;
  const slotSpan = SPAN_MS - 2 * HOUR_MS;
  const rows: Prisma.DeviceStatusRecordCreateManyInput[] = [];

  assignment.forEach((device, index) => {
    const start = windowStart + HOUR_MS + Math.round((index / cycleCount) * slotSpan);
    const pumpDevice = isPump(device);
    const durationMinutes = (pumpDevice ? 20 : 15) + (index % 4) * 5;

    rows.push({
      farmId,
      deviceId: device.id,
      receivedAt: new Date(start),
      payload: {
        [SEED_MARKER]: true,
        state: "ONLINE",
        ...(pumpDevice ? { pumpOn: true } : { valveOpen: true }),
      },
    });
    rows.push({
      farmId,
      deviceId: device.id,
      receivedAt: new Date(start + durationMinutes * 60_000),
      payload: {
        [SEED_MARKER]: true,
        state: "ONLINE",
        ...(pumpDevice ? { pumpOn: false } : { valveOpen: false }),
      },
    });
  });

  rows.sort(
    (left, right) =>
      new Date(left.receivedAt).getTime() - new Date(right.receivedAt).getTime(),
  );

  return rows;
}

async function insertTelemetry(
  rows: Prisma.TelemetryRecordCreateManyInput[],
): Promise<number> {
  return insertRows(rows, (data) => prisma.telemetryRecord.create({ data }));
}

async function insertStatus(
  rows: Prisma.DeviceStatusRecordCreateManyInput[],
): Promise<number> {
  return insertRows(rows, (data) => prisma.deviceStatusRecord.create({ data }));
}

async function insertRows<
  T extends {
    farmId: string;
    deviceId: string;
    receivedAt: Date | string;
    payload: Prisma.InputJsonValue;
  },
>(
  rows: T[],
  createOne: (row: T) => Promise<unknown>,
): Promise<number> {
  // MongoDB has no multi-document insert in the Prisma query API on every
  // version, so use small concurrent batches instead of one round trip per row.
  const chunkSize = 10;

  for (let index = 0; index < rows.length; index += chunkSize) {
    const chunk = rows.slice(index, index + chunkSize);
    await Promise.all(chunk.map((row) => createOne(row)));
  }

  return rows.length;
}

async function main() {
  const cleanOnly = process.argv.includes("--clean");
  const removedTelemetry = await deleteSeededRecords(TELEMETRY_COLLECTION);
  const removedStatus = await deleteSeededRecords(STATUS_COLLECTION);
  log(
    `Removed previous seed data: telemetry=${removedTelemetry} status=${removedStatus}`,
  );

  if (cleanOnly) {
    log("Seed cleanup complete.");
    return;
  }

  const farm = await resolveFarm();

  if (farm.devices.length === 0) {
    throw new Error(`Farm ${farm.name} (${farm.id}) has no devices`);
  }

  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const telemetryRows = buildTelemetry(farm.id, farm.devices, now);
  const statusRows = buildStatus(farm.id, farm.devices, now);

  if (telemetryRows.length !== TELEMETRY_TARGET) {
    throw new Error(
      `Expected ${TELEMETRY_TARGET} telemetry rows, built ${telemetryRows.length}`,
    );
  }

  if (statusRows.length !== STATUS_TARGET) {
    throw new Error(
      `Expected ${STATUS_TARGET} status rows, built ${statusRows.length}`,
    );
  }

  const insertedTelemetry = await insertTelemetry(telemetryRows);
  const insertedStatus = await insertStatus(statusRows);
  const seededTelemetry = await countSeededRecords(TELEMETRY_COLLECTION);
  const seededStatus = await countSeededRecords(STATUS_COLLECTION);

  log("");
  log(`Farm: ${farm.name} (${farm.id})`);
  log(`Window: last 7 days, ending ${new Date(now).toISOString()}`);
  log(`Telemetry inserted: ${insertedTelemetry} (seeded total: ${seededTelemetry})`);
  log(`Status inserted:    ${insertedStatus} (seeded total: ${seededStatus})`);
  log("");
  log("Devices used:");
  for (const device of farm.devices) {
    log(`  - ${device.name} [${device.type}] ${device.id}`);
  }
  log("");
  log("Try these Copilot questions:");
  log('  - "How is moisture today compared to yesterday?"');
  log('  - "How long did the pump run in the last 7 days?"');
  log('  - "Did it rain in the last 3 days, and for how long?"');
  log('  - "இன்று நேற்றுடன் ஒப்பிடும்போது மண்ணின் ஈரப்பதம் எப்படி?"');
  log("");
  log("Remove seeded rows with: npm run seed:history -- --clean");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
