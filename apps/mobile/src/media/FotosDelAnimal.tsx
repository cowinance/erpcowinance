import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { API_URL, useSync } from '@/sync/SyncContext';
import { Card } from '@/components/ui';
import { CapturaDeFoto } from '@/camara/CapturaDeFoto';
import { useStyles, useTheme, type Theme } from '@/useTheme';
import { describirTamano, motivoParaNoSubir } from './foto-reglas';
import { prepararFoto } from './preparar-foto';
import { useColaDeFotos } from './ColaDeFotosContext';
import { FotoRechazada, MiniaturaEnEspera } from './FotoEnEspera';
import { fotosDe } from './cola-de-fotos';

/**
 * Fotos del animal, contra el módulo `media` de la API.
 *
 * **Las fotos ahora QUEDAN si no hay señal** (B-04, hallazgo O-8). Antes esta pantalla llamaba a
 * `authFetch` directo: la foto fallaba y no quedaba nada. Era la única captura de la app que no
 * cumplía la promesa del resto, y la foto de una lesión en el corral es justamente la que no se
 * puede volver a sacar al día siguiente.
 *
 * Siguen SIN viajar por el motor de sincronización, que eso no cambió y no debía cambiar: el motor
 * mueve filas y hechos con HLC y `seq`, y una foto no se fusiona ni tiene conflicto. Tiene su
 * propia cola, con su propio techo. Ver `cola-de-fotos.ts`.
 *
 * Lo que la pantalla muestra, y que antes no existía: lo que está esperando señal se ve, con la
 * imagen a la vista — no como un número. Es cómo la persona reconoce su propio trabajo.
 */

interface FotoRemota {
  attachment_id: string;
  file_id: string;
  token: string;
  mime: string;
  is_primary: boolean;
  caption: string | null;
}

const urlDeFoto = (f: FotoRemota) => `${API_URL}/files/${f.file_id}/content?t=${encodeURIComponent(f.token)}`;

export function FotosDelAnimal({ animalId }: { animalId: string }) {
  const T = useTheme();
  const styles = useStyles(makeStyles);
  const sync = useSync();
  const cola = useColaDeFotos();
  const [fotos, setFotos] = useState<FotoRemota[] | null>(null);
  const [sacando, setSacando] = useState(false);
  const [preparando, setPreparando] = useState(false);
  const [aviso, setAviso] = useState('');

  const puedeVer = sync.puede('hato', 'read');
  const puedeSubir = sync.puede('hato', 'write');
  const enEspera = fotosDe(cola.fotos, animalId);

  const cargar = useCallback(async () => {
    if (!puedeVer) return;
    try {
      const r = await sync.authFetch(`/animals/${animalId}/photos`);
      if (r.ok) setFotos(await r.json());
      else setFotos([]);
    } catch {
      // Sin señal no hay fotos que mostrar; no es un error que haya que gritar.
      setFotos([]);
    }
  }, [animalId, puedeVer, sync]);

  useEffect(() => {
    // Carga asíncrona: el `setState` ocurre DESPUÉS del primer `await`, no mientras corre el
    // efecto. La regla no puede ver a través del await y lo reporta igual.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    cargar();
  }, [cargar]);

  /**
   * Cuando la cola TERMINA de vaciarse, la foto ya está en el servidor: se vuelve a pedir la lista
   * para que la miniatura local dé lugar a la de verdad.
   *
   * Se compara contra la cuenta anterior y no se mira solo si hoy hay cero. `cargar` cambia de
   * identidad en cada `bump()` del motor —o sea en cada captura de cualquier pantalla—, así que
   * una condición de «hay cero» dispararía un GET de fotos cada vez que alguien pesa un animal.
   * Lo que interesa es la transición de «había esperando» a «ya no».
   */
  const enEsperaAntes = useRef(0);
  useEffect(() => {
    const seVacio = enEsperaAntes.current > 0 && enEspera.length === 0;
    enEsperaAntes.current = enEspera.length;
    if (seVacio) cargar();
  }, [enEspera.length, cargar]);

  /** Antes de abrir la cámara: si no hay lugar, se dice ahora y no con la foto ya sacada. */
  function intentarSacar() {
    const sinLugar = cola.motivoParaNoSacar();
    if (sinLugar) {
      setAviso(sinLugar);
      return;
    }
    setAviso('');
    setSacando(true);
  }

  async function encolarFoto(uri: string, ancho: number, alto: number) {
    setSacando(false);
    setPreparando(true);
    setAviso('');
    try {
      const lista = await prepararFoto(uri, ancho, alto);
      // El techo del servidor se sigue comprobando acá: encolar una foto que el servidor va a
      // rechazar por tamaño es ocupar el teléfono para nada.
      const motivo = motivoParaNoSubir(lista.dataUrl);
      if (motivo) {
        setAviso(motivo);
        return;
      }
      const sinLugar = await cola.encolar(animalId, lista.dataUrl, lista.bytes);
      if (sinLugar) {
        setAviso(sinLugar);
        return;
      }
      // Se dice QUÉ pasó con la foto, sin prometer que ya subió.
      setAviso(
        sync.offlineSim
          ? `Foto guardada (${describirTamano(lista.bytes)}). Sube cuando haya señal.`
          : `Foto guardada (${describirTamano(lista.bytes)}). Subiendo…`,
      );
    } catch {
      setAviso('No se pudo guardar la foto en el teléfono.');
    } finally {
      setPreparando(false);
    }
  }

  if (!puedeVer) return null;

  if (sacando) {
    return <CapturaDeFoto onTomada={(f) => encolarFoto(f.uri, f.width, f.height)} onCerrar={() => setSacando(false)} />;
  }

  const total = (fotos?.length ?? 0) + enEspera.length;

  return (
    <Card>
      <Text style={styles.titulo}>Fotos {fotos ? `(${total})` : ''}</Text>

      {fotos === null ? (
        <Text style={styles.tenue}>Cargando…</Text>
      ) : total === 0 ? (
        <Text style={styles.tenue}>Todavía no tiene fotos.</Text>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: T.space['2'] }}>
          {/* Lo que está esperando va PRIMERO: es lo recién sacado y lo que puede necesitar algo. */}
          {enEspera.map((f) => (
            <MiniaturaEnEspera key={f.id} foto={f} />
          ))}
          {(fotos ?? []).map((f) => (
            <View key={f.attachment_id}>
              <Image source={{ uri: urlDeFoto(f) }} style={styles.miniatura} contentFit="cover" transition={150} />
              {f.is_primary && (
                <View style={styles.principal}>
                  <Ionicons name="star" size={11} color="#fff" />
                </View>
              )}
            </View>
          ))}
        </ScrollView>
      )}

      {/* Las rechazadas van en fila completa: tienen un motivo y dos decisiones. */}
      {enEspera
        .filter((f) => f.estado === 'rechazada')
        .map((f) => (
          <FotoRechazada key={f.id} foto={f} />
        ))}

      {puedeSubir && (
        <>
          <Pressable
            onPress={intentarSacar}
            disabled={preparando}
            style={[styles.boton, preparando && { opacity: 0.4 }]}
            accessibilityRole="button"
            accessibilityLabel="Sacar foto del animal"
          >
            {preparando ? (
              <ActivityIndicator color={T.brand700} />
            ) : (
              <>
                <Ionicons name="camera-outline" size={18} color={T.brand700} />
                <Text style={styles.botonTexto}>Sacar foto</Text>
              </>
            )}
          </Pressable>
          {/*
            Dicho antes de sacarla. Lo que cambió respecto de la versión anterior: ya no avisa que
            la foto se pierde sin señal, porque ya no se pierde.
          */}
          <Text style={styles.tenue}>
            {sync.offlineSim
              ? 'Sin señal la foto queda guardada en el teléfono y sube cuando haya.'
              : 'Las fotos quedan guardadas en el teléfono hasta que suben.'}
          </Text>
          {cola.aviso ? <Text style={styles.aviso}>{cola.aviso}</Text> : null}
        </>
      )}

      {!!aviso && <Text style={styles.aviso}>{aviso}</Text>}
    </Card>
  );
}

const makeStyles = (T: Theme) =>
  StyleSheet.create({
    titulo: { fontSize: T.type.subheading, fontWeight: '600', color: T.ink, marginBottom: T.space['2'] },
    tenue: { fontSize: T.type.caption, color: T.ink3, marginTop: T.space['1.5'] },
    aviso: { fontSize: T.type.caption, color: T.ink2, marginTop: T.space['1.5'] },
    // Cuadrado: sin texto que escale, el alto fijo es lo correcto para una miniatura.
    miniatura: { width: 92, height: 92, borderRadius: T.radiusSm, backgroundColor: T.borderSubtle },
    principal: {
      position: 'absolute',
      top: 6,
      left: 6,
      backgroundColor: 'rgba(0,0,0,0.6)',
      borderRadius: 8,
      paddingHorizontal: 5,
      paddingVertical: 3,
    },
    boton: {
      minHeight: 48,
      marginTop: T.space['2.5'],
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: T.space['1.5'],
      borderRadius: T.radiusSm,
      borderWidth: 1,
      borderColor: T.borderStrong,
    },
    botonTexto: { fontSize: T.type.body, fontWeight: '600', color: T.brand700 },
  });
