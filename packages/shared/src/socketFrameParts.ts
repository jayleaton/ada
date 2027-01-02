import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";

// Old clients omit these; old servers ignore them, or split only text frames whatever its value.
export const SOCKET_FRAME_PARTS_QUERY_PARAM = "frameParts";
// "1" asks for text parts only; "2" also asks for binary (deflated) parts.
export const SOCKET_FRAME_PARTS_VERSION = "2";
export const SOCKET_ACK_WINDOW_QUERY_PARAM = "ackWindow";
export const DEFAULT_SOCKET_ACK_WINDOW = 4;
export const MAX_SOCKET_ACK_WINDOW = 4;
// Byte-windowed streams cap the bytes in flight and stay 1-for-1 on Ack across client and server.
export const SOCKET_BYTE_WINDOWED_STREAMS: ReadonlySet<string> = new Set([
  WS_METHODS.terminalAttach,
  WS_METHODS.terminalObserve,
]);

// WebSocket messages arrive whole. At 4,000 bytes/s each part takes about
// 12 seconds, leaving margin before the client's 15-second liveness timeout.
export const SOCKET_FRAME_PART_BYTES = 48 * 1024;

export function parseSocketAckWindow(value: string | null | undefined): number {
  if (value === null || value === undefined || !/^\d+$/.test(value)) return 1;
  const parsed = Number.parseInt(value, 10);
  return Math.max(1, Math.min(parsed, MAX_SOCKET_ACK_WINDOW));
}

function isSurrogatePairAt(text: string, index: number, code: number): boolean {
  if (code < 0xd800 || code > 0xdbff || index + 1 >= text.length) return false;
  const next = text.charCodeAt(index + 1);
  return next >= 0xdc00 && next <= 0xdfff;
}

// No JSON message starts with a record separator. It marks every part but the last.
const PART_PREFIX = "\u001e";
// Binary frames are raw deflate, whose first byte can never be 0x1e or 0x1f: both declare
// the reserved block type 0b11. Every binary part carries one, as its data is arbitrary.
const BINARY_PART_PREFIX = 0x1e;
const BINARY_LAST_PART_PREFIX = 0x1f;
const LONG_ASCII_RUN = 16;

/** Every part of a split message but its last. */
export const isSocketFramePart = (frame: string): boolean => frame.startsWith(PART_PREFIX);

// The RPC client only counts frames that decode to messages as liveness, and
// ignores pongs, so each held-back part reads to it as one.
const PART_RECEIVED_FRAME = '{"_tag":"Pong"}';

// Hand-scans a little further first, so a run that ends soon after the
// threshold never pays for a regex call that would skip nothing.
function asciiRunEnd(frame: string, index: number, nonAscii: RegExp): number {
  const scanEnd = Math.min(frame.length, index + LONG_ASCII_RUN);
  let end = index + 1;
  while (end < scanEnd && frame.charCodeAt(end) < 0x80) end++;
  if (end < scanEnd || end === frame.length) return end;
  nonAscii.lastIndex = end;
  return nonAscii.test(frame) ? nonAscii.lastIndex - 1 : frame.length;
}

/** Splits on the UTF-8 size the frame has on the wire, never inside a surrogate pair. */
export function splitSocketFrame(
  frame: string,
  partBytes = SOCKET_FRAME_PART_BYTES,
): Arr.NonEmptyReadonlyArray<string> {
  // UTF-8 spends at most 3 bytes on a UTF-16 code unit.
  if (frame.length * 3 <= partBytes) return [frame];
  const parts: Array<string> = [];
  let start = 0;
  let index = 0;
  const payload = partBytes - PART_PREFIX.length;
  const nonAscii = Number.isInteger(payload) && payload > 0 ? /[^\0-\x7f]/g : null;
  // Short ASCII runs stay in the byte loop, so dense non-Latin text never pays for a
  // regex call. 0 (never reached by the counter) disables the skip; Infinity would
  // turn the hot comparison into a float one.
  const longRun = nonAscii === null ? 0 : LONG_ASCII_RUN;
  let bytes = PART_PREFIX.length;
  while (index < frame.length) {
    let run = 0;
    while (index < frame.length) {
      const code = frame.charCodeAt(index);
      let size = 1;
      if (code < 0x80) {
        if (++run === longRun) break;
      } else {
        run = 0;
        size = isSurrogatePairAt(frame, index, code) ? 4 : code < 0x800 ? 2 : 3;
      }
      if (bytes + size > partBytes) {
        parts.push(PART_PREFIX + frame.slice(start, index));
        start = index;
        bytes = PART_PREFIX.length;
      }
      bytes += size;
      index += size === 4 ? 2 : 1;
    }
    if (nonAscii === null || index >= frame.length) break;
    const runStart = index;
    index = asciiRunEnd(frame, index, nonAscii);
    const splitAt = runStart + Math.max(0, partBytes - bytes);
    if (splitAt >= index) {
      bytes += index - runStart;
      continue;
    }
    parts.push(PART_PREFIX + frame.slice(start, splitAt));
    start = splitAt;
    while (start + payload < index) {
      parts.push(PART_PREFIX + frame.slice(start, start + payload));
      start += payload;
    }
    bytes = PART_PREFIX.length + (index - start);
  }
  return Arr.append(parts, frame.slice(start));
}

function splitBinarySocketFrame(
  frame: Uint8Array,
  partBytes = SOCKET_FRAME_PART_BYTES,
): Arr.NonEmptyReadonlyArray<Uint8Array> {
  if (frame.length <= partBytes) return [frame];
  const parts: Array<Uint8Array> = [];
  let start = 0;
  for (; frame.length - start >= partBytes; start += partBytes - 1) {
    const part = new Uint8Array(partBytes);
    part[0] = BINARY_PART_PREFIX;
    part.set(frame.subarray(start, start + partBytes - 1), 1);
    parts.push(part);
  }
  const last = new Uint8Array(frame.length - start + 1);
  last[0] = BINARY_LAST_PART_PREFIX;
  last.set(frame.subarray(start), 1);
  return Arr.append(parts, last);
}

/** Server side: sends frames longer than one part as consecutive parts. */
export function splitLargeSocketFrames(socket: Socket.Socket, binary: boolean): Socket.Socket {
  const split = (chunk: string | Uint8Array): Arr.NonEmptyReadonlyArray<string | Uint8Array> =>
    typeof chunk === "string"
      ? splitSocketFrame(chunk)
      : binary
        ? splitBinarySocketFrame(chunk)
        : [chunk];
  return Socket.make({
    reader: socket.reader,
    writer: Effect.map(socket.writer, (writer) => ({
      write: (chunk) =>
        typeof chunk === "string" || chunk instanceof Uint8Array
          ? writer.writeAll(split(chunk))
          : writer.write(chunk),
      writeAll: (chunks) => writer.writeAll(Arr.flatMap(chunks, split)),
    })),
  });
}

/** The server's splitter for the frame parts a client's socket URL asks for, if any. */
export function socketFrameSplitterFor(
  url: URL,
): ((socket: Socket.Socket) => Socket.Socket) | undefined {
  const version = url.searchParams.get(SOCKET_FRAME_PARTS_QUERY_PARAM);
  if (version === null) return undefined;
  const binary = Number(version) >= 2;
  return (socket) => splitLargeSocketFrames(socket, binary);
}

/** Client side: joins parts back into whole frames. */
export function joinSocketFrameParts(socket: Socket.Socket): Socket.Socket {
  return Socket.make({
    reader: Effect.map(socket.reader, (reader) => {
      let pending = "";
      let pendingBinary: Array<Uint8Array> = [];
      const joinBinary = (frame: Uint8Array) => {
        if (frame[0] === BINARY_PART_PREFIX) {
          pendingBinary.push(frame.subarray(1));
          return PART_RECEIVED_FRAME;
        }
        if (frame[0] !== BINARY_LAST_PART_PREFIX) return frame;
        pendingBinary.push(frame.subarray(1));
        const whole = new Uint8Array(pendingBinary.reduce((size, part) => size + part.length, 0));
        let offset = 0;
        for (const part of pendingBinary) {
          whole.set(part, offset);
          offset += part.length;
        }
        pendingBinary = [];
        return whole;
      };
      const join = (frame: string | Uint8Array) => {
        if (typeof frame !== "string") return joinBinary(frame);
        if (isSocketFramePart(frame)) {
          pending += frame.slice(PART_PREFIX.length);
          return PART_RECEIVED_FRAME;
        }
        if (pending === "") return frame;
        const whole = pending + frame;
        pending = "";
        return whole;
      };
      return {
        upgrade: reader.upgrade,
        pull: Effect.map(reader.pull, Arr.map(join)),
      };
    }),
    writer: socket.writer,
  });
}
