# Multiplayer protocol v1

The wire format is UTF-8 JSON over WebSocket (`/ws`). `packages/shared/src/protocol.ts` is the TypeScript contract; this document defines the language-neutral rules so another server (including a future Rust implementation) can use the same protocol.

## Coordinates and ownership

- Room cells use Web Mercator z14 tile coordinates. Each driver subscribes to the 3×3 neighborhood around their current cell. Neighboring neighborhoods overlap so players remain visible while crossing a cell edge.
- Positions are WGS84 longitude/latitude in degrees. The car's vertical position is `altitudeMeters` above the local ground plane.
- Velocity is split into east, north, and up meters per second. Heading is radians clockwise from north, normalized to `[0, 2π)`; speed is meters per second and is signed for reverse.
- Clients simulate their own car locally and send snapshots. The server owns connection identity, anonymous handle, room membership, ordering, rate limits, and the canonical bounded snapshot it relays. It rejects invalid data and limits displacement; it does not yet run Rapier on the server, so this is not cheat-proof authoritative physics.

Every client and server message includes `version: 1`. Unknown types, unsupported versions, malformed JSON, binary frames, and messages over 4 KiB are rejected.

## Client → server

- `hello`: `{ version: 1, type: "hello", handle, car }`. Must be the first message. `car` uses the snapshot schema below.
- `state`: `{ version: 1, type: "state", seq, car }`. Increasing non-negative integer `seq`; send at 10 Hz. The server accepts at most 20 per second.
- `relocate`: `{ version: 1, type: "relocate", seq, car }`. Used after an explicit location change; limited to six per minute.
- `chat`: `{ version: 1, type: "chat", text }`. Plain text, max 160 Unicode code points, three messages per ten seconds.
- `ping`: `{ version: 1, type: "ping", clientTimeMs }`. The server returns a `pong` with the same timestamp and its own clock.
- `route`: `{ version: 1, type: "route", requestId, destination }`. Requests an A* route from the sender's current position to a WGS84 destination. The server allows two requests per minute and limits destinations to 7 km from the current position.

Snapshot schema:

```json
{
  "position": { "longitude": -104.99, "latitude": 39.74 },
  "altitudeMeters": 0.6,
  "velocity": {
    "eastMetersPerSecond": 0,
    "northMetersPerSecond": 0,
    "upMetersPerSecond": 0
  },
  "headingRadians": 0,
  "speedMetersPerSecond": 0
}
```

The server rejects non-finite values and coordinates outside geographic bounds; it normalizes heading, clamps altitude/speed/vertical velocity, limits horizontal velocity magnitude to 36 m/s, and limits ordinary snapshot displacement using elapsed server time. Relocations may change regions, but are rate-limited.

## Server → client

- `welcome`: assigned `playerId`, sanitized `handle`, server time.
- `roster`: current nearby `players` on join and when interest changes.
- `states`: a batch of changed nearby players, flushed every 100 ms.
- `player-left`: a nearby player left the shared interest area or disconnected.
- `chat`: sanitized text, sender identity, and server time.
- `world`: a bounded shared-world `snapshot` sent every 500 ms. It contains `status`, up to 48 deterministic ambient actors, up to 24 traffic controls, and `serverTimeMs`. Each actor has an id, kind, WGS84 position, heading, and speed; traffic controls include kind, state, position, and time remaining.
- `pong`: echoed client timestamp and server time.
- `error`: stable error `code` and readable `message`.
- `route-result`: `{ result }`, with `requestId` and either `{ ok: true, points, distanceMeters, travelTimeSeconds }` or `{ ok: false, message }`.

Public player entries have `{ id, handle, car, serverTimeMs }`. Clients retain recent snapshots, render 100 ms behind, interpolate position/heading, and extrapolate velocity for at most 150 ms. They remove players absent from the latest roster.

## Initial limits

- 64 players per z14 cell; at most 96 relayed peers per client.
- 2,000 open connections per process.
- 60 total inbound messages/second and 20 state snapshots/second per connection.
- 256 KiB server-side socket backpressure limit; slow consumers are disconnected. World snapshots are capped at 12 KiB; route requests are limited to two per minute.
- Anonymous handles are ephemeral. There are no player accounts, persistent player records, or voice chat. OSM road data is cached server-side for six hours; player vehicle physics are not authoritative in v1.
