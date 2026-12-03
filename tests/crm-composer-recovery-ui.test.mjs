import assert from "node:assert/strict";
import test from "node:test";
import { pendingMessage, workspaceComposerProbe, workspaceWelcomeProbe, templateComposerProbe, publicPolicyProbe } from "./helpers/crm-composer-harness.mjs";

test("el primer envío manda la bienvenida y conserva el borrador hasta que el asesor lo envíe", async () => {
  const p = workspaceWelcomeProbe();
  assert.match(p.html(), /Enviar bienvenida/);
  assert.match(p.html(), /Vista previa de la bienvenida/);
  await p.submit();
  const sent = p.calls.filter(call => call.method === "POST");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.get("text"), p.text);
  assert.equal(sent[0].body.get("file"), null);
  assert.match(p.html(), /aceptó la bienvenida/);
  assert.match(p.html(), />Este texto se conserva para después<\/textarea>/);
  await p.submit();
  const replies = p.calls.filter(call => call.method === "POST");
  assert.equal(replies.length, 2);
  assert.equal(replies[1].body.get("text"), "Este texto se conserva para después");
});

test("un rechazo confirmado de la bienvenida conserva la foto y permite enviar con la versión actual", async () => {
  const file = new File(["imagen de prueba"], "foto-crm.jpg", { type: "image/jpeg" });
  const p = workspaceWelcomeProbe({ file, updatedVersion: 5, respond: request => {
    if (request.method === "DELETE") return { cancelled: true };
    if (request.method === "GET") return { message: null, uncertain: false, canCancel: true };
    if (request.body.get("version") === "4") return Response.json({ error: "La conversación cambió.", code: "VERSION_CONFLICT" }, { status: 409 });
    return { message: { ...pendingMessage, deliveryStatus: "accepted" }, uncertain: false };
  } });
  await p.submit();
  assert.equal(p.calls.filter(call => call.method === "POST").length, 1);
  const [first, consultation, cancellation] = p.calls;
  const attemptId = first.body.get("requestId");
  assert.equal(consultation.method, "GET");
  assert.match(consultation.url, new RegExp(`requestId=${attemptId}$`));
  assert.equal(cancellation.method, "DELETE");
  assert.deepEqual(JSON.parse(cancellation.body), { requestId: attemptId });
  const html = p.html();
  assert.match(html, /La conversación cambió/);
  assert.match(html, /foto-crm\.jpg/);
  assert.match(html, />Este texto se conserva para después<\/textarea>/);
  assert.doesNotMatch(html, /Consultar envío/);
  assert.equal(p.storage.size, 0);
  await p.submit();
  const [, next] = p.calls.filter(call => call.method === "POST");
  assert.equal(next.body.get("version"), "5");
  assert.notEqual(next.body.get("requestId"), attemptId);
  assert.equal(next.body.get("text"), p.text);
  assert.equal(next.body.get("file"), null);
});

test("un error de envío conserva el bloqueo cuando la consulta encuentra un intento incierto", async () => {
  const p = workspaceWelcomeProbe({ respond: request => request.method === "GET"
    ? { message: { ...pendingMessage, deliveryStatus: "uncertain" }, uncertain: true, canCancel: false }
    : Response.json({ error: "La conversación cambió.", code: "VERSION_CONFLICT" }, { status: 409 }) });
  await p.submit();
  assert.deepEqual(p.calls.filter(call => call.url.includes("/messages")).map(call => call.method), ["POST", "GET"]);
  assert.match(p.html(), /Consultar envío/);
  assert.match(p.html(), /<textarea[^>]*disabled=""/);
  assert.equal(p.storage.size, 1);
});
test("el rechazo de un nuevo intento por un envío anterior deja editable el borrador", async () => {
  for (const code of ["UNRESOLVED_SEND", "UNCERTAIN_DUPLICATE"]) {
    const p = workspaceWelcomeProbe({ respond: request => {
      if (request.method === "GET") return { message: null, canCancel: true };
      if (request.method === "DELETE") return { cancelled: true };
      return Response.json({ error: "El envío anterior sigue pendiente de confirmación.", code }, { status: 409 });
    } });
    await p.submit();
    assert.deepEqual(p.calls.filter(call => call.url.includes("/messages")).map(call => call.method), ["POST", "GET", "DELETE"]);
    const html = p.html();
    assert.match(html, /El envío anterior sigue pendiente de confirmación/);
    assert.match(html, />Este texto se conserva para después<\/textarea>/);
    assert.doesNotMatch(html, /<textarea[^>]*disabled=""|Consultar envío/);
    assert.equal(p.storage.size, 0);
  }
});

test("una falla de red conserva el bloqueo sin cancelar ni reenviar", async () => {
  const p = workspaceWelcomeProbe({ respond: () => { throw new Error("Red temporal"); } });
  await p.submit();
  assert.deepEqual(p.calls.map(call => call.method), ["POST"]);
  assert.match(p.html(), /Red temporal/);
  assert.match(p.html(), /Consultar envío/);
  assert.match(p.html(), /<textarea[^>]*disabled=""/);
  assert.equal(p.storage.size, 1);
});

test("audio con identificación incierta conserva el borrador bloqueado y sólo permite consultar", () => {
  const html = workspaceComposerProbe().html();
  assert.match(html, /identificación del archivo está pendiente/); assert.match(html, /audio-prueba.ogg/);
  assert.match(html, /Asesor: Asesor · prueba aislada/); assert.match(html, /Por confirmar/); assert.match(html, /En cola/);
  assert.equal((html.match(/Enviado por<\/span><strong>Asesor · prueba aislada/g) || []).length, 2);
  assert.match(html, /<textarea[^>]*disabled=""[^>]*>Texto conservado<\/textarea>/);
  assert.match(html, /aria-label="Quitar archivo"[^>]*disabled=""/);
  assert.match(html, /Consultar envío/); assert.doesNotMatch(html, /Continuar envío|Cancelar intento/);
});
test("continuar audio usa sólo el intento persistido sin volver a cargar texto ni archivo", async () => {
  const p = workspaceComposerProbe({ canResume: true, canCancel: true, respond: () => ({ message: { ...pendingMessage, deliveryStatus: "accepted" }, uncertain: false }) });
  await p.click("Continuar envío");
  const [request] = p.calls.filter(item => item.method === "POST");
  assert.equal(request.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(request.body), { action: "resume", requestId: "88888888-8888-4888-8888-888888888888" });
  assert.equal(p.calls.filter(item => item.method === "POST").length, 1);
  assert.match(p.html(), /WhatsApp aceptó el mensaje/); assert.doesNotMatch(p.html(), /class="crm_filePreview"|Continuar envío/);
});
test("consultar no envía y respeta las nuevas capacidades antes de permitir cancelar", async () => {
  const p = workspaceComposerProbe({ respond: request => request.method === "DELETE" ? { cancelled: true } : { message: pendingMessage, uncertain: true, canResume: false, canCancel: true } });
  await p.click("Consultar envío"); assert.equal(p.calls.filter(item => item.method !== "GET").length, 0);
  assert.match(p.html(), /Cancelar intento/); assert.doesNotMatch(p.html(), /Continuar envío/);
  await p.click("Cancelar intento");
  const request = p.calls.find(item => item.method === "DELETE");
  assert.deepEqual(JSON.parse(request.body), { requestId: "88888888-8888-4888-8888-888888888888" });
  assert.doesNotMatch(p.html(), /Consultar envío/);
});
test("un fallo al continuar exige nueva consulta antes de ofrecer otra operación", async () => {
  const p = workspaceComposerProbe({ canResume: true, canCancel: true, respond: () => { throw new Error("Red temporal"); } });
  await p.click("Continuar envío");
  const html = p.html(); assert.match(html, /Red temporal/); assert.match(html, /Consultar envío/);
  assert.doesNotMatch(html, /Continuar envío|Cancelar intento/); assert.match(html, /<textarea[^>]*disabled=""/);
});
test("un envío que WhatsApp confirma como fallido desbloquea el borrador sin repetirlo", async () => {
  const p = workspaceComposerProbe({ respond: () => ({ message: { ...pendingMessage, deliveryStatus: "failed", deliveryError: "WhatsApp rechazó el envío." }, uncertain: false }) });
  await p.click("Consultar envío");
  const html = p.html();
  assert.match(html, /WhatsApp rechazó el envío/);
  assert.match(html, /audio-prueba\.ogg/);
  assert.match(html, />Texto conservado<\/textarea>/);
  assert.doesNotMatch(html, /<textarea[^>]*disabled=""|Consultar envío|Revisar borrador/);
  assert.equal(p.storage.size, 0);
  assert.ok(p.calls.every(call => call.method === "GET"));
});
test("al reabrir un chat se consulta automáticamente su intento guardado y se conserva el bloqueo sólo si sigue incierto", async () => {
  for (const status of ["accepted", "failed", "uncertain", "missing"]) {
    const p = workspaceComposerProbe({ restored: true, respond: () => ({
      message: status === "missing" ? null : { ...pendingMessage, deliveryStatus: status }, uncertain: status === "uncertain", canCancel: status === "missing",
    }) });
    await p.runRestore();
    const attempts = p.calls.filter(call => call.url.includes("/messages"));
    assert.equal(attempts.length, 1);
    assert.match(attempts[0].url, /requestId=88888888-8888-4888-8888-888888888888$/);
    assert.ok(p.calls.every(call => call.method === "GET"));
    const blocked = status === "uncertain" || status === "missing";
    assert.equal(p.storage.size, Number(blocked));
    assert.equal(/<textarea[^>]*disabled=""/.test(p.html()), blocked);
    assert.equal(/Cancelar intento/.test(p.html()), status === "missing");
  }
});
test("un intento incierto antiguo permite redactar otro mensaje sólo tras consultar el servidor", async () => {
  const p = workspaceComposerProbe({ respond: () => ({ message: { ...pendingMessage, deliveryStatus: "uncertain" }, uncertain: true, canStartNew: true }) });
  assert.doesNotMatch(p.html(), /Redactar otro mensaje/);
  await p.click("Consultar envío");
  assert.match(p.html(), /Redactar otro mensaje/);
  await p.click("Redactar otro mensaje");
  const html = p.html();
  assert.match(html, /El envío anterior sigue sin confirmarse/);
  assert.doesNotMatch(html, /<textarea[^>]*disabled=""|audio-prueba\.ogg|Texto conservado|Consultar envío/);
  assert.equal(p.storage.size, 0);
  assert.ok(p.calls.every(call => call.method === "GET"));
});
test("plantilla conserva variables comerciales y firma de servidor de sólo lectura en la vista previa", async () => {
  const p = templateComposerProbe(), html = p.html();
  assert.match(html, /readOnly=""[^>]*value="Asesora autenticada"/i);
  assert.match(html, /Hola Cliente de prueba\nAsesor: Asesora autenticada/);
  assert.doesNotMatch(html, /Nombre manipulado/);
  const signature = p.nodes(node => node.type === "input" && node.props.readOnly)[0];
  signature.props.onChange({ target: { value: "Nombre ajeno" } });
  await p.click("Enviar plantilla");
  const request = p.calls.find(item => item.method === "POST");
  assert.deepEqual(JSON.parse(request.body).parameters, { "body:1": "Cliente de prueba" });
  assert.match(p.html(), /WhatsApp aceptó la plantilla/);
});
test("plantilla sin firma autenticada no habilita el envío aunque las otras variables estén completas", () => {
  const p = templateComposerProbe({ serverName: "" });
  assert.equal(p.nodes(node => typeof node.props?.onClick === "function" && node.props.children === "Enviar plantilla")[0].props.disabled, true);
});
test("los avisos aprobados renderizan contacto y navegación pública sin rótulo de borrador", () => {
  for (const name of ["privacidad", "eliminacion-de-datos"]) {
    const { metadata, html } = publicPolicyProbe(name);
    assert.deepEqual(metadata.robots, { index: true, follow: true });
    assert.match(html, /mailto:andres03bk@gmail.com/); assert.match(html, /href="\/privacidad"/); assert.match(html, /href="\/eliminacion-de-datos"/);
    assert.match(html, /<main id="policy-content"/); assert.doesNotMatch(html, /Borrador para revisión/);
  }
});
