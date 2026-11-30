import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { compile, hookProbe } from "./helpers/crm-ui-harness.mjs";

const messages = "app/dashboard/crm/mensajes/";
const stickers = compile("lib/crm-internal-stickers.ts", {});
const types = compile("lib/crm-internal-types.ts", {});
const ui = { Button: props => React.createElement("button", { ...props, variant: undefined }) };
const icon = () => null;
const composerTools = compile("app/dashboard/crm/composer-tools.tsx", {
  react: React, "react/jsx-runtime": jsx, "./crm-ui": ui,
});
const imports = {
  "@/app/dashboard/_components/dashboard-icon": icon,
  "@/lib/crm-internal-stickers": stickers,
  "@/lib/crm-internal-types": types,
  "../composer-tools": { ...composerTools, default: () => null },
  "../crm-ui": ui,
};

function composerProbe() {
  const drafts = [];
  const props = {
    peerId: 32, peerName: "Asesora de prueba", sending: false, disabled: false, sendError: "",
    draft: { text: "Borrador", requestId: "anterior", attachment: null }, onSubmit: async () => {},
    onChange(draft) { drafts.push(draft); props.draft = draft; },
  };
  const probe = hookProbe(`${messages}internal-composer.tsx`, props, {}, {
    window: { requestAnimationFrame: callback => callback() },
  }, [], "default", imports);
  return { ...probe, props, drafts, find: predicate => probe.nodes(predicate)[0] };
}

test("pegar una imagen conserva el borrador del chat, y pegar texto usa el comportamiento normal", () => {
  const probe = composerProbe();
  const form = () => probe.find(node => node.type === "form");
  let intercepted = 0;
  const preventDefault = () => { intercepted++; };
  form().props.onPaste({ clipboardData: { files: [], items: [] }, preventDefault });
  assert.equal(intercepted, 0);
  assert.equal(probe.drafts.length, 0);

  const image = new File(["fixture"], "imagen-clipboard.png", { type: "image/png" });
  form().props.onPaste({ clipboardData: { files: [], items: [{ kind: "file", type: "image/png", getAsFile: () => image }] }, preventDefault });
  assert.equal(intercepted, 1);
  assert.deepEqual(probe.drafts.at(-1), { text: "Borrador", requestId: null, attachment: { file: image } });
  assert.ok(probe.find(node => node.props?.["aria-label"] === "Adjunto listo para enviar"));

  probe.find(node => node.props?.["aria-label"] === "Quitar adjunto").props.onClick();
  assert.equal(probe.drafts.at(-1).attachment, null);
  assert.equal(probe.drafts.at(-1).text, "Borrador");
});

test("el archivo, los emojis y los stickers se preparan con controles separados antes de enviar", () => {
  const probe = composerProbe();
  for (const [type, extension] of [["application/pdf", "pdf"], ["video/mp4", "mp4"], ["audio/webm", "webm"]]) {
    const input = probe.find(node => node.type === "input" && node.props.type === "file");
    const file = new File(["fixture"], `anexo.${extension}`, { type });
    const currentTarget = { files: [file], value: file.name };
    input.props.onChange({ currentTarget });
    assert.equal(currentTarget.value, "");
    assert.equal(probe.drafts.at(-1).attachment.file, file);
  }
  const button = label => probe.find(node => node.props?.["aria-label"] === label);
  button("Stickers").props.onClick();
  button("¡Hola!").props.onClick();
  assert.deepEqual(probe.drafts.at(-1).attachment, { stickerId: "hola" });
  button("Emojis").props.onClick();
  button("Saludo").props.onClick();
  assert.equal(probe.drafts.at(-1).text, "Borrador👋");
  assert.deepEqual(probe.drafts.at(-1).attachment, { stickerId: "hola" });
});

test("el historial reproduce audio y video, muestra imágenes y descarga documentos autenticados", () => {
  const { InternalMessageBody } = compile(`${messages}internal-composer.tsx`, {
    ...imports, react: React, "react/jsx-runtime": jsx,
  });
  const url = "/api/crm/internos?media=prueba&profileId=32";
  const render = attachment => renderToStaticMarkup(React.createElement(InternalMessageBody, {
    message: { id: "prueba", senderId: 17, text: "Texto del mensaje", attachment },
  }));
  assert.match(render({ kind: "image", name: "captura.png", size: 4096, url }), /<img[^>]+alt="captura\.png"/);
  assert.match(render({ kind: "audio", name: "nota.webm", size: 4096, url }), /<audio[^>]+controls/);
  assert.match(render({ kind: "video", name: "prueba.mp4", size: 4096, url }), /<video[^>]+controls/);
  const pdf = render({ kind: "document", name: "archivo.pdf", size: 4096, url });
  assert.match(pdf, /href="\/api\/crm\/internos\?media=prueba&amp;profileId=32" download="archivo\.pdf"/);
  assert.match(pdf, /<p>Texto del mensaje<\/p>/);
  assert.match(render({ kind: "sticker", stickerId: "hola" }), /aria-label="Sticker: ¡Hola!"/);
});

test("una grabación interna se adjunta en el navegador sin acceder al canal de WhatsApp", async () => {
  const files = [];
  const recording = new File(["nota"], "grabacion.webm", { type: "audio/webm" });
  const probe = hookProbe("app/dashboard/crm/composer-tools.tsx", {
    conversationId: "32", disabled: false, rawAudio: true, onAudio: file => files.push(file), onEmoji() {},
  }, { 3: { file: recording, url: "blob:grabacion" } }, {
    fetch: () => assert.fail("No debe usarse la API de WhatsApp en Mensajes internos"),
  });
  await probe.click("Usar audio");
  assert.deepEqual(files, [recording]);
  assert.equal(probe.states.get(3), null);
});
