import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { modules } from "./invoice-payments-test-helpers.mjs";
const load = (spawn = () => { throw Error("unexpected conversion"); }) => modules({}, { mocks: { "server-only": {}, "node:child_process": { spawn } } }).load("lib/crm-audio.ts");
const request = (type, bytes, extra = false) => {
  const f = new FormData(); f.set("file", new Blob([bytes], { type }), "grabacion.webm");
  if (extra) f.set("path", "untrusted");
  return new Request("https://conectamos.test", { method: "POST", body: f });
};
test("audio valida formato real y rechaza campos ajenos antes de invocar el conversor", async () => {
  const { readCrmRecording } = load();
  const webm = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...Array(20).fill(0)]);
  assert.deepEqual(await readCrmRecording(request("audio/webm", webm)), webm);
  await assert.rejects(readCrmRecording(request("audio/webm", webm, true)), /única grabación/);
  await assert.rejects(readCrmRecording(request("audio/webm", "<script>invalid</script>")), e => e.status === 415);
  await assert.rejects(readCrmRecording(request("text/html", webm)), e => e.status === 415);
});
test("conversión usa entrada pipe, demuxer fijo, shell deshabilitado y salida Opus validada", async () => {
  let command;
  const output = Buffer.from("OggS000000000000OpusHead0000000000");
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = { resume() {} }; child.stdin = new EventEmitter();
  child.kill = () => {}; child.stdin.end = () => queueMicrotask(() => { child.stdout.emit("data", output); child.emit("close", 0); });
  const { convertCrmRecording } = load((...args) => { command = args; return child; });
  assert.deepEqual(Buffer.from(await convertCrmRecording(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...Array(20).fill(0)]))), output);
  assert.equal(command[0], "ffmpeg"); assert.equal(command[2].shell, false); assert.equal(command[2].windowsHide, true);
  assert.equal(command[1][command[1].indexOf("-protocol_whitelist") + 1], "pipe");
  assert.equal(command[1][command[1].indexOf("-f") + 1], "matroska");
});
test("cancelación previa impide iniciar un proceso de audio", async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(load().convertCrmRecording(new Uint8Array(20), controller.signal), e => e.status === 408);
});
