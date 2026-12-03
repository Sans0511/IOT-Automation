# IoT Digital Twin Farm Management System

A digital twin for farm automation. See your farm on a live visual layout and turn pumps and valves on or off from the dashboard.

**Built with:** Next.js 16 · React 19 · TypeScript · Tailwind CSS · React-Konva · Prisma 6.19.3 + MongoDB · Redis · MQTT · same-origin Server-Sent Events (SSE) at `/api/realtime/stream`, deployed on Vercel.

**Deployed at:** https://iot-automation-rho.vercel.app

> Keep Prisma pinned to `6.19.3`. Prisma 7 has no MongoDB connector.

---

## How it works

| Process | Command | What it does |
| --- | --- | --- |
| Web/API/SSE | `npm run dev` locally, Vercel in production | Dashboard, login, APIs, layout editor, device commands, and same-origin `/api/realtime/stream` |
| MQTT worker | `npm run mqtt:worker` | Runs outside Vercel on a long-lived host; subscribes to cloud MQTT, caches the latest snapshots in Redis, appends telemetry/status history to MongoDB, republishes through Redis Pub/Sub, and runs the stale-sensor watchdog |
| Simulator (optional) | `npm run simulate:moisture` | Publishes fake device telemetry/status over MQTT for testing |
| Legacy WS/health service (optional) | `npm run ws:server` | Optional WebSocket stream on `:3001/ws` with `:3001/health` endpoints; not used by the Vercel dashboard |

```mermaid
flowchart LR
  Browser -->|HTTP/SSE| Next[Vercel Next.js]
  Next --> Mongo[(MongoDB)]
  Next -->|MQTT command| EMQX[(EMQX Cloud MQTT)]
  Devices --> EMQX
  EMQX --> Worker[External MQTT Worker]
  Worker --> Redis[(Redis)]
  Worker --> Mongo
  Redis --> Next
```

All long-running processes must share the same MongoDB, Redis, MQTT, and JWT settings. Vercel runs the web app, APIs, and SSE stream only.

---

## Features

- **Green & White dashboard** with a responsive sidebar, role-aware navigation, and logout with confirmation.
- **Digital twin layout:** `1200x800` React-Konva canvas with device placements, background items, flow connections, drag-to-arrange editing, and fullscreen viewing.
- **Remote device control:** double-click a pump or valve to open a green confirmation modal, then publish `ON` or `OFF` through cloud MQTT.
- **Pre-execution safety checks:** pump/valve commands are checked for offline devices, active rain, redundant state changes, and stale or missing live data before the confirmation modal or Copilot executes anything.
- **Live visuals:** device status updates over SSE, animated raindrops when a rain detector reports `RAINING`, plus `STALE` and `OFFLINE` states.
- **Layout versioning:** saves are conflict-safe; a stale save returns `409` so the editor can be reloaded before saving again.
- **Admin management:** admin-only users, farms, and layout routes. Users can only access their own farms.
- **Auth:** HttpOnly access/refresh cookies, refresh rotation, session-family revocation, and confirmed logout.

---

## Screenshots

### Digital Twin Layout

![Digital Twin Layout](docs/screenshots/dashboard-canvas.png)

Green & White `1200×800` farm canvas with pumps, valves, and live telemetry.

### Rain & Stale Watchdog

![Rain & Stale Watchdog](docs/screenshots/rain-and-stale.png)

Raindrop visual state (`RAINING`) and `60s` stale sensor indicator (`STALE`).

### Manual Device Control

![Manual Device Control](docs/screenshots/manuall_on_off.png)

Manual pump/valve ON and OFF control from the digital twin layout.

### Confirmation Modal

![Confirmation Modal](docs/screenshots/on_off_model.png)

Green confirmation modal shown before an ON/OFF device command is sent.

### Layout Creation Canvas

![Layout Creation Canvas](docs/screenshots/layout_creation_canva.png)

React-Konva layout editor canvas for placing devices, background items, and flow connections.

### Layout Creation Settings

![Layout Creation Settings](docs/screenshots/layout_creation_settings.png)

Layout editor settings and controls used while building and publishing the digital twin.

### Devices & Access

![Devices & Access](docs/screenshots/devices&access.png)

Device and access management views for the farm.

### User Creation

![User Creation](docs/screenshots/user_creation.png)

Admin view for creating users and assigning roles.

### Farm Creation

![Farm Creation](docs/screenshots/farm_creation.png)

Farm creation form with owner assignment.

---

## Data model

- **User** has a role: `ADMIN` or `USER`.
- **Farm** belongs to one user.
- **Device** belongs to one farm.
- **FarmLayout** is one per farm (canvas `1200x800`, with placements, background items, and flow connections).
- **AuditLog** records Copilot chat turns, AI tool calls, and device commands with actor, farm/device scope, outcome, and timing. Indexed by `farmId`, `deviceId`, `userId`, `source`, `action`, `requestId`, and `sessionId`, each paired with `createdAt`.

Controllable device types: `PUMP`, `MOTOR_PUMP`, `VALVE`, `SOLENOID_VALVE`.

Layout saves use a version number. A stale save returns `409`, so reload before saving again. Choosing **publish** also creates real `Device` records for preset placements.

---

## Cloud MQTT remote control

Production does not rely on a local broker or same-network device control. The Vercel web app publishes pump/valve `ON`/`OFF` commands to EMQX Cloud, and the external MQTT worker plus devices can connect from other networks.

Primary production broker URL:

```text
mqtts://<user>:<password>@<host>:8883
```

If TCP `8883` is blocked by a network or firewall, use the EMQX Cloud WebSocket Secure fallback:

```text
wss://<user>:<password>@<host>:8084/mqtt
```

Use the same encoded broker URL in Vercel and in the external MQTT worker. In production, `MQTT_BROKER_URL` must use `mqtts://` or `wss://` and include credentials; anonymous brokers are rejected by `src/lib/mqttClient.ts`.

---

## MQTT topics

| Purpose | Topic | Sent by |
| --- | --- | --- |
| Command | `farm/{farmId}/device/{deviceId}/command` | Web API |
| Status | `farm/{farmId}/device/{deviceId}/status` | Device or UI command cache |
| Telemetry | `farm/{farmId}/device/{deviceId}/telemetry` | Device |

**MQTT payload examples**

```json
{ "state": "ON" }
{ "state": "OFF" }
{ "state": "ONLINE", "pumpOn": true }
{ "state": "ONLINE", "valveOpen": false }
{ "state": "RAINING" }
{ "moisture": 52 }
```

The command API body is `{ "command": "ON" }` or `{ "command": "OFF" }`; the app publishes `{ "state": "ON" }` or `{ "state": "OFF" }` to the command topic with QoS 1 and waits for broker acknowledgement.

Other states: `OFFLINE`, `STALE`.

---

## EMQX credentials and ACLs

`MQTT_BROKER_URL` is a URL, so special characters in the password must be percent-encoded:

| Character | Encoded |
| --- | --- |
| `@` | `%40` |
| `#` | `%23` |
| `:` | `%3A` |

For example, `p@ss#1:2` should be written as `p%40ss%231%3A2` inside the broker URL. An unencoded `@` is parsed as the host separator and will break authentication.

Required EMQX ACL rules:

| Action | Topic filter |
| --- | --- |
| `publish` | `farm/+/device/+/command` |
| `subscribe` | `farm/+/device/+/status` |
| `subscribe` | `farm/+/device/+/telemetry` |

The web app needs the publish rule for commands. The external MQTT worker needs both subscribe rules.

---

## Live flows

**Command:** Double-click a pump/valve → green confirmation modal shows the target, requested action, current state, and pre-execution safety conditions → user confirms → `POST /api/devices/{id}/command` re-checks access, device type, and live safety (offline, stale/no-data, active rain, redundant state) → publishes MQTT command with QoS 1 → UI updates optimistically → real device status replaces it. A blocked command returns `409` with `code: "SAFETY_BLOCKED"` and a structured `safety` payload; nothing is published.

**Status:** Device or command result → cloud MQTT → external worker → Redis cache and Pub/Sub → `/api/realtime/stream` SSE → dashboard.

**Telemetry:** Device → cloud MQTT → external worker → Redis Pub/Sub → SSE → dashboard. The worker also caches the latest telemetry snapshot in Redis for read APIs.

**History:** The worker appends every status message and sampled telemetry (default once per minute, `HISTORY_TELEMETRY_SAMPLE_SECONDS`) to MongoDB. The Copilot reads bounded aggregates from this history for trends, rain events, and pump/valve runtime; history starts when the worker is first deployed with these models.

**Stale watchdog:** The worker checks telemetry last-seen timestamps every 10 seconds. A sensor with no telemetry for 60 seconds is marked `STALE`; when telemetry returns, it is marked `ONLINE`.

**Rain:** A `RAIN_DETECTION` device reporting `RAINING` enables animated raindrops over the published layout.

**SSE client:** Uses a bounded reconnect (2s, 4s, 8s, 16s, 30s). After 5 failed attempts it stops and shows **Status offline** with a manual **Retry live status** button.

---

## Device command safety

Pump and valve commands pass the same shared safety engine (`src/lib/device-safety.ts`) in the dashboard, the HTTP command route, and Copilot. Checks use cached live status/telemetry plus every `RAIN_DETECTION` device on the same farm.

| Condition | Severity | Behavior |
| --- | --- | --- |
| Device reports `OFFLINE` | Blocker | Command cannot be prepared or executed |
| Active `RAINING` and the request turns irrigation `ON` | Blocker | Turning irrigation `OFF` remains allowed |
| Redundant state change (already running/open or stopped/closed) | Blocker | Command is rejected so duplicate MQTT messages are not sent |
| Status/telemetry is `STALE` | Warning | Command is allowed after the warning is shown and confirmed |
| No live status/telemetry yet | Warning | Current state is reported as unknown; command is allowed after confirmation |

Each condition carries a stable `code`, severity, English `message`, Tamil `messageTa`, and the observation time when available. A blocked result also includes the current runtime state and the active rain devices.

**Copilot confirmation flow**

1. `prepareDeviceCommand` runs the safety checks and either returns `confirmation_required` with a short-lived token or `blocked` with structured blockers. It never publishes MQTT.
2. The confirmation card shows the farm, device, requested action, current state, warnings/blockers, and token expiry. Copilot explains every condition in clear English.
3. `confirmAndExecuteDeviceCommand` can only run in a later chat request with the exact `confirmationId`, `deviceId`, and `state`. The confirmation card supplies these automatically when the user clicks **Confirm & Execute**; the user never copies IDs. It re-runs ownership and safety checks, then consumes the token so it cannot be replayed.
4. Rejections are audited: expired/used/mismatched tokens, user mismatch, same-request execution, device changes, safety blockers, and user cancellation. Cancelling in the UI consumes the token through `POST /api/ai/confirmations/{id}/cancel`.
5. If Redis is unavailable, preparation fails closed (no token is issued). If live status cannot be read, the command is prepared with a cache-degraded warning and the safety result reports unknown/no live data; audit context records `cacheDegraded`.

**Time zone:** Times are stored in UTC and shown to users in India Standard Time (IST, `Asia/Kolkata`) as `03 Dec 2026, 9:30 AM IST`. The sidebar clock and Copilot replies use the same simple format.

---

## Voice input and output (Farm Copilot)

Farm Copilot can listen to a question and read answers aloud using the browser's native Web Speech APIs. The app does not upload or store audio, and no paid STT/TTS service is required.

**Voice input (mic button)**

- Uses `SpeechRecognition` / `webkitSpeechRecognition`.
- Uses Indian English (`en-IN`) recognition.
- Shows a live listening state and interim transcript. Final text is inserted into the composer so it can be edited or sent normally.
- One recognition session runs at a time. It stops on send, close, or unmount and never auto-retries. Permission, no-speech, missing-microphone, network, and unsupported-browser errors show clear guidance.

**Voice output (Listen button)**

- Uses `window.speechSynthesis` / `SpeechSynthesisUtterance`. Every assistant answer has a **Listen** toggle; starting another answer or closing the panel stops the previous one.
- Uses the best available English (`en-IN`) voice and falls back to the browser's default voice when a matching voice is missing.
- Markdown is stripped before speaking, and long answers are split into sentence-sized chunks so mobile TTS does not cut off.
- Voices load asynchronously on Chrome/Edge through `voiceschanged`; Safari may expose only a subset of installed voices.

**Browser notes**

- Microphone access requires HTTPS in production (localhost is allowed during development).
- Chrome/Edge on Android and desktop provide the best `en-IN` recognition support. Safari/iOS supports speech recognition, but installed voices and recognition quality vary by device and OS version.
- The browser may use its own online speech service. The Farm Copilot server never receives audio.
- If a browser has no speech recognition, the mic still shows a clear unsupported message and the text composer keeps working. If TTS is unavailable, the Listen button is hidden.
- iOS Safari requires a user tap before speech starts; the Listen button satisfies that requirement. Long answers are chunked for reliability.

---

## Security

- **Login:** Access token (15 min) and refresh token (7 days), both in HttpOnly cookies with `Path=/`, `SameSite=Lax`, and `Secure` in production. Tokens are never in the response body.
- **Refresh session:** One refresh session is stored per user in Redis. Refresh tokens rotate on every use while keeping the same family ID.
- **Family revocation:** Reusing an already-rotated refresh token from the current family revokes the whole session family.
- **New login:** A new login replaces the stored single session; refresh tokens from an older login are rejected because their family no longer matches.
- **Logout:** `POST /api/auth/logout` revokes the refresh session family and clears both auth cookies.
- **Roles:** `USER` sees only their own farms. `ADMIN` can manage everything, but can't demote or delete themselves, and at least one admin must remain.
- **Realtime stream:** Checks access token and farm ownership before opening the SSE connection.
- **MQTT in production:** Must use `mqtts://` or `wss://` with a username and password. Set least-privilege ACLs on the broker.

**Not built in yet (add at platform level):** rate limiting, CSP/security headers.

---

## Audit log

Every Copilot request and device command writes a best-effort `AuditLog` row to MongoDB. This gives an operator-level trail for “who asked for what, on which farm/device, and what happened” without storing chat history or raw telemetry.

| Source | Action | What is recorded |
| --- | --- | --- |
| `AI_CHAT` | `chat.request` | Chat start/completion/abort/failure, model, step count, tool-call count, finish reason, duration |
| `AI_TOOL` | `tool.call` | Each AI tool call (read or control), sanitized inputs/outputs, outcome, error code/message, tool duration |
| `AI_CONTROL` | `device.command.prepare` | Prepared pump/valve command intent, device scope, safety warnings/blockers, confirmation rejected/unavailable |
| `AI_CONTROL` | `device.command` | Confirmed execution outcome, safety blockers/warnings, MQTT publish success/failure, cache result, confirmation rejection/cancellation |
| `HTTP_DEVICE_COMMAND` | `device.command` | `POST /api/devices/{id}/command` intent, not-found/forbidden/non-controllable rejection, safety blockers/warnings, MQTT success/failure |

Shared fields: `createdAt`, `actorType` (`USER`/`SYSTEM`), `userId`, `userEmail`, `userRole`, `sessionId`, `requestId`, `source`, `action`, `toolName`, `farmId`, `deviceId`, `outcome` (`success`/`failure`/`error`), `summary`, `input`, `context`, `errorCode`, `errorMessage`, and `durationMs`.

**Bounding and redaction**

- Strings are truncated to 500 characters (shorter limits for ids, emails, codes, and summaries).
- Arrays keep 10 items, objects keep 20 keys, JSON depth is capped at 4, and each payload is capped at 100 nodes; cut content becomes `[TRUNCATED]`.
- Sensitive object keys (`password`, `secret`, `authorization`, `cookie`, `api_key`, `*_token`, `confirmationId`, and similar) are replaced with `[REDACTED]`.
- Credentials embedded in URLs, `Bearer` tokens, JWTs, and sensitive query parameters are redacted from strings.
- Chat messages, raw telemetry payloads, and MQTT credentials are never stored in full.

**Failure isolation:** audit writes go through `recordAuditLog()` in `src/lib/audit-log.ts`, which catches and logs every failure (with a 2-second timeout) and returns `false`. A MongoDB outage or slow audit write cannot fail a command, MQTT publish, SSE stream, or AI response.

**Query examples**

```ts
// Recent activity for one farm
await prisma.auditLog.findMany({
  where: { farmId },
  orderBy: { createdAt: "desc" },
  take: 50,
});

// Everything that touched one pump/valve
await prisma.auditLog.findMany({
  where: { deviceId, createdAt: { gte: since } },
  orderBy: { createdAt: "desc" },
});

// Failed control attempts
await prisma.auditLog.findMany({
  where: { outcome: "error", source: { in: ["AI_CONTROL", "HTTP_DEVICE_COMMAND"] } },
  orderBy: { createdAt: "desc" },
});
```

```js
// mongosh
db.AuditLog.find({ farmId: ObjectId("<farmId>") }).sort({ createdAt: -1 }).limit(50)
```

Rows are not deleted automatically. Add a MongoDB TTL index on `createdAt` (or a scheduled cleanup job) for your retention policy.

---

## API quick reference

| Area | Routes |
| --- | --- |
| Auth | `POST /api/auth/login` · `POST /api/auth/refresh` · `POST /api/auth/logout` · `POST /api/auth/register` (admin) |
| Farms | `GET/POST /api/farms` · `GET/PATCH/DELETE /api/farms/{id}` |
| Devices | `GET/POST /api/devices` · `GET/PATCH/DELETE /api/devices/{id}` |
| Command | `POST /api/devices/{id}/command` with `{ "command": "ON" }` (returns `safety`; `409 SAFETY_BLOCKED` when blocked) |
| Layout | `GET /api/layout?email=` |
| Dashboard realtime SSE | `GET /api/realtime/stream?farmId=` |
| Telemetry SSE | `GET /api/telemetry/stream?farmId=&deviceId=` |
| Copilot | `POST /api/ai/chat` (access-token cookie, SSE UI message stream) |
| Copilot confirmations | `POST /api/ai/confirmations/{id}/cancel` (consumes a prepared token and audits the rejection) |
| Admin | `/api/admin/farms`, `/api/admin/farms/{id}/layout` (GET/PUT), `/api/admin/users/{id}` |
| Optional WS/health service | `GET :3001/health` · `GET :3001/health/ready` only when `npm run ws:server` is running |

Errors always look like `{ "error": "message" }`.

---

## Quick start

**Needs:** Node 22 (20.9+ works), MongoDB, Redis, and an MQTT broker. For local development, a local broker such as `mqtt://localhost:1883` is fine; production requires secure cloud MQTT credentials.

```bash
npm install
cp .env.example .env
npm run db:generate
npm run db:push
```

**Key environment variables**

```text
DATABASE_URL="mongodb://localhost:27017/iot-automation"
REDIS_URL="redis://localhost:6379"
JWT_ACCESS_SECRET="long-random-value"
JWT_REFRESH_SECRET="different-long-random-value"
MQTT_BROKER_URL="mqtt://localhost:1883"
WS_PORT="3001"
WEBSOCKET_ALLOWED_ORIGINS="http://localhost:3000"
```

`WS_PORT` and `WEBSOCKET_ALLOWED_ORIGINS` are only for the optional standalone WebSocket/health server. The dashboard uses same-origin SSE, so no separate WebSocket host or `NEXT_PUBLIC_WS_URL` is required.

Generate a secret:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

The simulator also needs `FARM_ID`, `DEVICE_ID`, `PUMP_DEVICE_ID`, `VALVE_1_DEVICE_ID`, `VALVE_2_DEVICE_ID`, and `RAIN_DEVICE_ID`.

**Create the first admin:** There is no sign-up page. Hash a password, then insert a user in MongoDB:

```bash
node -e "console.log(require('bcryptjs').hashSync('change-me', 12))"
```

```json
{ "name": "Administrator", "email": "admin@example.com", "password": "<hash>", "role": "ADMIN" }
```

**Run it** (one terminal each):

```bash
npm run dev
npm run mqtt:worker
npm run simulate:moisture   # optional
npm run seed:history        # optional: 100 telemetry + 100 status records over 7 days
```

`npm run seed:history` targets the oldest farm with devices (override with `SEED_FARM_ID=<id>`). Seeded rows are marked in their payloads, so `npm run seed:history -- --clean` removes only demo data. Re-running the seed replaces the previous demo rows.

Open `http://localhost:3000`. In production, use `npm run build && npm run start`, and run the MQTT worker separately. The dashboard streams realtime updates from its own `/api/realtime/stream` route; `npm run ws:server` is optional and not used by the dashboard.

---

## Vercel deployment

Vercel runs the Next.js web app, APIs, and SSE stream. It does not run the MQTT worker. Run `npm run mqtt:worker` separately on a long-lived host such as a VPS, Railway, Render, or Fly, with the same MongoDB, Redis, MQTT, and JWT settings.

Production URL: https://iot-automation-rho.vercel.app

Vercel build settings:

- Framework: Next.js
- Build command: `npm run build`
- Install command: `npm install`
- Output: default/auto

Set these in **Vercel Project Settings → Environment Variables**:

```text
DATABASE_URL="mongodb+srv://<user>:<password>@<cluster>/iot-automation"
REDIS_URL="rediss://default:<password>@<endpoint>:<port>"
JWT_ACCESS_SECRET="long-random-value"
JWT_REFRESH_SECRET="different-long-random-value"
MQTT_BROKER_URL="mqtts://<user>:<password>@<host>:8883"
MQTT_CACHE_TTL_SECONDS="86400"
```

The MQTT worker also reads `HISTORY_TELEMETRY_SAMPLE_SECONDS` (default `60`, valid 5–3600). Status messages are always persisted; only telemetry is sampled. Run `npx prisma db push` once against the shared MongoDB so the `TelemetryRecord` and `DeviceStatusRecord` collections and indexes exist.

If EMQX Cloud TCP `8883` is unavailable, use the WSS fallback in both Vercel and the worker:

```text
MQTT_BROKER_URL="wss://<user>:<password>@<host>:8084/mqtt"
```

Remember to percent-encode password characters such as `@`, `#`, and `:` inside `MQTT_BROKER_URL`. Apply the EMQX ACL rules listed above.

Do not set `NEXT_PUBLIC_WS_URL`. Vercel does not need `WS_PORT` or `WEBSOCKET_ALLOWED_ORIGINS`; the dashboard uses same-origin SSE at `/api/realtime/stream`.

Redeploy after changing Vercel env vars, and restart the external MQTT worker after changing its env vars. Confirm the SSE response uses `Content-Type: text/event-stream` and is not buffered by a proxy.

---

## Optional WebSocket / health service

`npm run ws:server` starts the legacy WebSocket service on `WS_PORT` (default `3001`) and serves:

- `GET /health`
- `GET /health/ready`
- `ws://<host>:<port>/ws`

These `:3001` health endpoints belong only to this optional WebSocket/health service. They are not Vercel routes and are not served by `npm run mqtt:worker`. The Vercel dashboard does not require this service.

---

## Simulator

`hardware-similator.js` publishes fake data over MQTT only. It sends moisture every `INTERVAL_MS` (default 1s) and repeats a 46-second cycle of valve, pump, and rain events. Stop it with Ctrl+C.

---

## Testing

```bash
npm test && npm run lint && npm run typecheck && npm run build
npx prisma validate
```

**Quick live check:** Start the web app and MQTT worker (plus the simulator for test data), sign in, confirm the moisture gauge moves, double-click a pump/valve and confirm the command, stop the simulator for 60+ seconds to see `STALE`, and verify `/api/realtime/stream`. If the optional WS/health service is running, also check `:3001/health/ready`.

Smoke-test MQTT:

```bash
mosquitto_pub -h <host> -p 8883 -u <user> -P <pass> -q 1 \
  -t "farm/<farmId>/device/<deviceId>/telemetry" -m '{"moisture":52}'
```

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Keeps redirecting to `/login` | Check `JWT_ACCESS_SECRET`, the `access_token` cookie, and cookie expiry |
| `/admin` sends you to `/` | The user's role isn't `ADMIN` |
| Dashboard says "reconnecting" | Check `/api/realtime/stream`, `REDIS_URL`, and that the MQTT worker is running |
| Dashboard says "Status offline" | The bounded stream retries were exhausted; use **Retry live status** after checking Redis and the worker |
| AI chat says the daily limit was reached | Wait for the reset time shown in the quota pill, or raise `AI_DAILY_LIMIT` |
| Login or a device command times out | Check the network and retry once; clients never retry in a loop |
| Mic does nothing or permission is denied | Allow microphone access for the site, use HTTPS, and try Chrome or Edge |
| Mic says voice input is not supported | Use a browser with `SpeechRecognition`, or type the message; Firefox support varies |
| No voice when reading aloud | Install an English text-to-speech voice in the OS or browser, then reload the page |
| Speech stops on mobile | Answers are chunked for reliability; keep the screen awake and tap **Listen** again |
| Listen button is missing | The browser has no `speechSynthesis` support; text answers still work |
| SSE stream `401` | Sign in again; secrets must match across web processes |
| SSE stream `404` | Farm not found, or not yours |
| Gauge empty | Start the worker and simulator; check topic, sensor ID, and EMQX subscribe ACL |
| `Unable to complete send device command` | Check `MQTT_BROKER_URL`, password URL-encoding, `mqtts`/`wss`, EMQX publish ACL, device ID, and device type |
| Commands fail only on one network | Try the WSS fallback `wss://<user>:<password>@<host>:8084/mqtt` |
| Sensor never returns from `STALE` | Check telemetry topic, worker logs, and `telemetry:last-seen:*` keys in Redis |
| Layout save `409` | Reload the layout, then save again |
| Prisma errors | Use `6.19.3`; run `db:generate` and `db:push` |
| `:3001/health/ready` is `503` | The optional WS/health service is running but MongoDB, Redis, or MQTT is unhealthy |
| Logout doesn't end the session | Check the `refresh_token` cookie, Redis availability, and `POST /api/auth/logout` |

---

## Stability and low-overhead operation

The dashboard is designed to stay quiet when nothing is changing:

- **No client polling loops.** Live device status arrives through one same-origin SSE connection per open dashboard (`GET /api/realtime/stream`), with a 15-second heartbeat.
- **Bounded reconnects.** If the stream drops, the browser closes it and retries with exponential backoff (2s, 4s, 8s, 16s, 30s). After 5 failed attempts it stops and shows **Status offline** with a manual **Retry live status** button. Nothing retries in the background after that.
- **Explicit request timeouts.** Login and logout use 10-15s limits, manual device commands use 20s, and AI chat waits at most 30s for response headers. A timeout shows a friendly retry message instead of hanging.
- **AI quota failures are explicit.** Chat streams are never retried automatically. A `429` shows the daily limit and reset time; a degraded Redis quota check fails open and is labelled `Quota check degraded`.
- **Confirmation safety is preserved.** Tokens stay short-lived and single-use. Countdown timers stop at expiry, cancel consumes the token, and command requests do not retry automatically.
- **Voice stays in the browser.** Recognition and synthesis use browser APIs only. Audio is never sent to the app server, there are no background recognition restarts, and recognition/speech is cancelled when the panel closes, a new message is sent, or the component unmounts.
- **Best-effort audit logging.** A failed audit write is logged but is not retried in a loop and never blocks the device command response.
- **Low serverless overhead.** The web process has no background timers or jobs. Long-lived work (MQTT ingest, history sampling) runs in the external worker; SSE subscribers are closed and Redis subscriptions released on disconnect.

On Vercel, keep the function timeout above the expected SSE session length and make sure no proxy buffers `/api/realtime/stream`.

---

## Production checklist

- Node 22, with the external MQTT worker supervised and set to restart; Vercel runs the web/API/SSE processes
- On Vercel, set all runtime env vars in Project Settings and use encoded EMQX credentials
- HTTPS everywhere, and separate strong JWT secrets in a secret manager
- MongoDB with TLS, auth, allowlist, and backups
- Redis with AUTH/TLS and Pub/Sub
- EMQX Cloud over `mqtts://...:8883` or `wss://...:8084/mqtt`, anonymous access off, and least-privilege ACLs
- Proxy allows long-lived SSE responses without buffering
- Monitor Vercel `/api/realtime/stream`; monitor `:3001/health` and `:3001/health/ready` only if the optional WS/health service is deployed
- Logs centralized
- Rate limiting and WAF set up at the edge

---

## Good to know

- The latest status and telemetry snapshots are cached in Redis; durable history is stored in MongoDB.
- History aggregates are sampled and bounded. Long windows summarize the newest records and flag truncation, so treat them as estimates.
- The dashboard shows the first published farm (oldest first).
- Deleting or moving a device doesn't update saved layouts. Reopen and republish.
- One refresh session is stored per user; a new login replaces that stored session and older refresh tokens are rejected.
- Refresh rotation keeps the same family; reusing an already-rotated refresh token from that family revokes the whole family.
- Logout clears both auth cookies and revokes the refresh session family.
- The dashboard uses same-origin SSE, so no separate WebSocket host or `NEXT_PUBLIC_WS_URL` is required.
- `:3001/health` and `:3001/health/ready` belong to the optional WebSocket/health service, not Vercel or the MQTT worker.
