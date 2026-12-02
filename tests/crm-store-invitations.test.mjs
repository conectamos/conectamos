import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { createJiti } from 'jiti';
import { adapter, admin, advisor, directAuditor, fixture, migration, root } from './crm-test-helpers.mjs';

const jiti = createJiti(import.meta.url, {
  alias: { '@': root, 'server-only': path.join(root, 'node_modules/next/dist/compiled/server-only/empty.js') },
});
const invitations = await jiti.import('../lib/crm-store-invitations.ts');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN9sAAAAASUVORK5CYII=', 'base64');
const image = { bytes: png, mimeType: 'image/png' };

test('persists and protects complete store invitations while exposing only eligible branches to the CRM', async t => {
  const f = await fixture(t), db = adapter(f.db), now = f.now();
  const { getCrmStoreInvitationProfile: get, saveCrmStoreInvitationProfile: save,
    getCrmStoreInvitationImage: preview, listCrmStoreInvitations: catalog, loadCrmStoreInvitation: load } = invitations;
  const store = { direccion: '  Calle 10 # 2-30  ', informacion: 'Lunes a viernes\r\nDe 9 a. m. a 6 p. m.' };

  assert.equal(await get(admin, 1, db, now), null);
  await assert.rejects(save(admin, 1, store, db, now), { status: 400 });
  await assert.rejects(load(1, db), { status: 409, code: 'STORE_INVITATION_UNAVAILABLE' });
  await assert.rejects(catalog(advisor, db, now), { code: 'CRM_ADVISOR_NOT_IN_TEAM' });
  await f.connect(advisor);
  await assert.rejects(save(advisor, 1, { ...store, imagen: image }, db, now), { status: 403 });
  await assert.rejects(save({ ...advisor, central: true }, 1, { ...store, imagen: image }, db, now), { status: 403 });

  const saved = await save(directAuditor, 1, { ...store, imagen: image }, db, now);
  const digest = createHash('sha256').update(png).digest('hex');
  assert.deepEqual(saved, { direccion: 'Calle 10 # 2-30', informacion: 'Lunes a viernes\nDe 9 a. m. a 6 p. m.',
    imagenUrl: `/api/sedes/invitaciones/1/imagen?v=${digest}` });
  assert.deepEqual(await get(admin, 1, db, now), saved);
  assert.deepEqual(await catalog(advisor, db, now), [{ id: 1, nombre: 'Central' }]);
  await assert.rejects(preview(advisor, 1, db, now), { status: 403 });
  assert.deepEqual(Buffer.from((await preview(admin, 1, db, now)).bytes), png);

  const edited = await save(admin, 1, { ...store, informacion: 'Entrada principal' }, db, now);
  assert.equal(edited.imagenUrl, saved.imagenUrl);
  await assert.rejects(save(admin, 1, { ...store, imagen: { bytes: png, mimeType: 'image/jpeg' } }, db, now), { status: 415 });
  const result = await load(1, db);
  assert.equal(result.text, 'Te invitamos a visitar Central.\n\nDirección: Calle 10 # 2-30\n\nEntrada principal');
  assert.equal(result.attachment.sha256, digest);
  assert.equal(result.attachment.fileName, 'sede-1.png');

  await f.db.exec(migration);
  assert.equal((await load(1, db)).text, result.text);
  await f.db.query('UPDATE "Sede" SET activa=false WHERE id=1');
  assert.deepEqual(await catalog(directAuditor, db, now), []);
  await assert.rejects(load(1, db), { status: 409, code: 'STORE_INVITATION_UNAVAILABLE' });
  assert.equal((await get(directAuditor, 1, db, now)).informacion, 'Entrada principal');
  await f.db.query('UPDATE "Sede" SET "eliminadoEn"=now() WHERE id=1');
  await assert.rejects(get(directAuditor, 1, db, now), { status: 404 });
});
