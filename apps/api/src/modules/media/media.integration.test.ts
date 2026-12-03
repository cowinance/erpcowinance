import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { DbService } from '../../db/db.service';
import { requestContext } from '../../common/request-context';
import { fileKey, type FileStorage } from '../../application/ports/file-storage.port';
import { MediaService } from './media.service';

/**
 * B-04 · Subir una foto, contra PostgreSQL de verdad.
 *
 * El módulo `media` era el único de la API sin pruebas de integración (DT-5), y el test unitario
 * que existía lo decía en su propio comentario: «subir y listar sí necesitan base y queda para
 * integración». Esto es esa parte.
 *
 * Lo que vino a cerrar: **el reintento**. La cola de fotos del teléfono sube una foto y, si la
 * señal se corta antes de que llegue la respuesta —el caso normal en el campo, no el raro—, no
 * tiene forma de saber si el servidor la aplicó. Así que reintenta. El archivo ya se deduplicaba
 * por checksum, pero el VÍNCULO con el animal se insertaba siempre: la misma foto quedaba dos
 * veces en la ficha. Una cola que reintenta sola convierte eso de rareza en rutina.
 */
describe('media — subir fotos de un animal', () => {
  let db: DbService;
  let media: MediaService;
  let guardados: Map<string, Buffer>;
  let originalCwd: string;
  let tmp: string;
  let tenantId: string;
  let animalId: string;
  let userId: string;

  const como = <T>(fn: () => Promise<T>, role = 'owner'): Promise<T> =>
    requestContext.run({ userId, tenantId, role }, fn);

  /** Una imagen cualquiera: el servicio valida el data URL y el mime, no decodifica el JPEG. */
  const imagen = (contenido: string, mime = 'image/jpeg') =>
    `data:${mime};base64,${Buffer.from(contenido).toString('base64')}`;

  const fotosDelAnimal = () => como(() => media.listAnimalPhotos(animalId)) as Promise<any[]>;

  beforeAll(async () => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'media-'));
    process.chdir(tmp);
    process.env.SEED_DEMO = 'on';
    db = new DbService();
    await db.onModuleInit();
    tenantId = db.tenant;

    // Almacenamiento en memoria: lo que se prueba acá es la base y el vínculo, no el driver de
    // archivos, que tiene su propio puerto justamente para poder cambiarlo sin tocar esto.
    guardados = new Map<string, Buffer>();
    const storage: FileStorage = {
      kind: 'memoria',
      put: async (key, body) => void guardados.set(key, body),
      get: async (key) => guardados.get(key) ?? null,
    };
    media = new MediaService(db, storage);

    userId = (await db.query<{ id: string }>(`SELECT id FROM users WHERE email = 'cowinance@gmail.com'`))[0].id;
    // Un animal SIN foto, para que la primera que entre sea la principal.
    animalId = (
      await db.query<{ id: string }>(
        `SELECT id FROM animals WHERE tenant_id = $1 AND photo_file_id IS NULL AND deleted_at IS NULL LIMIT 1`,
        [tenantId],
      )
    )[0].id;
  }, 120_000);

  afterAll(() => {
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('la primera foto queda como principal y se puede listar', async () => {
    const res: any = await como(() => media.uploadAnimalPhoto(animalId, { data_url: imagen('foto-1') }));
    expect(res.is_primary, 'el animal no tenía foto: ésta pasa a ser la principal').toBe(true);
    expect(res.file_id).toBeTruthy();
    expect(res.token, 'sin token firmado la foto no se puede mostrar').toBeTruthy();

    const lista = await fotosDelAnimal();
    expect(lista).toHaveLength(1);
    expect(lista[0].is_primary).toBe(true);

    const animal = await db.query<{ photo_file_id: string }>(`SELECT photo_file_id FROM animals WHERE id = $1`, [
      animalId,
    ]);
    expect(animal[0].photo_file_id).toBe(res.file_id);
    expect(guardados.has(fileKey(tenantId, res.file_id)), 'los bytes se guardaron').toBe(true);
  }, 60_000);

  /**
   * EL TEST QUE FALLA SIN EL ARREGLO. Es exactamente lo que hace la cola cuando la respuesta se
   * perdió: manda los mismos bytes otra vez. Antes la ficha terminaba con la misma foto dos veces.
   */
  it('reintentar la misma foto no la duplica en la ficha', async () => {
    const antes = await fotosDelAnimal();
    const primera: any = await como(() => media.uploadAnimalPhoto(animalId, { data_url: imagen('foto-reintento') }));
    expect(await fotosDelAnimal()).toHaveLength(antes.length + 1);

    // El reintento, bytes idénticos.
    const otra: any = await como(() => media.uploadAnimalPhoto(animalId, { data_url: imagen('foto-reintento') }));
    expect(otra.file_id, 'el archivo se reutiliza por checksum').toBe(primera.file_id);

    const despues = await fotosDelAnimal();
    expect(despues, 'el vínculo no se duplica: es la misma foto').toHaveLength(antes.length + 1);

    // Y en la base hay UN solo vínculo vigente, no dos.
    const vinculos = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM attachments
       WHERE tenant_id = $1 AND entity_type = 'animal' AND entity_id = $2 AND file_id = $3 AND deleted_at IS NULL`,
      [tenantId, animalId, primera.file_id],
    );
    expect(vinculos[0].n).toBe(1);
  }, 60_000);

  it('una foto distinta sí se agrega, y la principal no cambia', async () => {
    const antes = await fotosDelAnimal();
    const principalAntes = antes.find((f: any) => f.is_primary)?.file_id;

    const res: any = await como(() => media.uploadAnimalPhoto(animalId, { data_url: imagen('foto-distinta') }));
    expect(res.is_primary, 'ya había principal: ésta no la desplaza').toBe(false);

    const despues = await fotosDelAnimal();
    expect(despues).toHaveLength(antes.length + 1);
    expect(despues.find((f: any) => f.is_primary)?.file_id).toBe(principalAntes);
  }, 60_000);

  /**
   * Los tres rechazos que la cola del teléfono clasifica como DEFINITIVOS. Importa que tengan
   * código estable: es con eso que la pantalla dice qué hacer en vez de mostrar un número.
   */
  it('un animal que no existe es 404 con código', async () => {
    await expect(
      como(() => media.uploadAnimalPhoto(randomUUID(), { data_url: imagen('huerfana') })),
    ).rejects.toMatchObject({ response: { code: 'animal.not_found' } });
  }, 60_000);

  it('algo que no es un data URL es 400 con código', async () => {
    await expect(
      como(() => media.uploadAnimalPhoto(animalId, { data_url: 'no soy una imagen' })),
    ).rejects.toMatchObject({ response: { code: 'media.invalid_data' } });
  }, 60_000);

  it('un data URL que no es imagen se rechaza', async () => {
    await expect(
      como(() => media.uploadAnimalPhoto(animalId, { data_url: imagen('texto', 'application/pdf') })),
    ).rejects.toMatchObject({ response: { code: 'media.not_image' } });
  }, 60_000);

  it('una imagen vacía se rechaza por tamaño', async () => {
    await expect(
      como(() => media.uploadAnimalPhoto(animalId, { data_url: 'data:image/jpeg;base64,=' })),
    ).rejects.toMatchObject({ response: { code: 'media.size' } });
  }, 60_000);

  /**
   * El ciclo completo: lo que sube es lo que después se sirve, con el token que devolvió la subida.
   * Sin esto, «la foto subió» no significa que alguien pueda verla.
   */
  it('lo que subió es lo que se sirve con su token', async () => {
    const res: any = await como(() => media.uploadAnimalPhoto(animalId, { data_url: imagen('ciclo-completo') }));
    const { buffer, mime } = await media.serve(res.file_id, res.token);
    expect(buffer.toString()).toBe('ciclo-completo');
    expect(mime).toBe('image/jpeg');
  }, 60_000);

  it('borrar una foto la saca de la ficha y promueve otra como principal', async () => {
    const lista = await fotosDelAnimal();
    const principal = lista.find((f: any) => f.is_primary)!;
    await como(() => media.deletePhoto(animalId, principal.file_id));

    const despues = await fotosDelAnimal();
    expect(despues.map((f: any) => f.file_id)).not.toContain(principal.file_id);
    expect(despues.find((f: any) => f.is_primary), 'queda otra como principal').toBeTruthy();
  }, 60_000);
});
