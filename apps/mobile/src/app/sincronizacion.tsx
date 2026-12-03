/**
 * Estado de sincronización (móvil): qué está pendiente de subir (detalle
 * legible de la cola local, visible offline), qué quedó APARTADO porque el
 * servidor lo rechazó, y los conflictos del servidor en revisión (requieren
 * conexión) con resolución de un toque.
 * "El usuario siempre sabe qué está pendiente" — doc Arquitectura §12.3.
 */
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSync, type QuarantineItem, type ServerConflict } from '@/sync/SyncContext';
import { Button, Card } from '@/components/ui';
import { useSyncRefresh } from '@/components/refresh';
import { borrarFallos, leerFallos } from '@/errors/crash-store';
import { formatCrashes, type CrashRecord } from '@/errors/crash-log';
import { useStyles, useTheme, type Theme } from '@/useTheme';
import { useColaDeFotos } from '@/media/ColaDeFotosContext';
import { FotoRechazada, MiniaturaEnEspera } from '@/media/FotoEnEspera';
import { TECHO_BYTES, describirBytes } from '@/media/cola-de-fotos';

const CONFLICT_LABEL: Record<string, string> = {
  semantic: 'Semántico',
  duplicate: 'Duplicado',
  concurrent_update: 'Edición concurrente',
};

/**
 * Qué hacer, en el idioma de quien lo lee. El código del servidor es estable y sirve para esto:
 * traducirlo a una acción concreta. Sin esta línea, la persona ve un rechazo y no sabe si el
 * problema es suyo, del teléfono o de la app — y la única salida que encuentra es descartar.
 */
const QUE_HACER: Record<string, string> = {
  'sync.sin_permiso': 'Tu rol ya no puede cargar esto. Si te lo habilitan, reintentalo.',
  'sync.unsupported_op': 'Esta versión de la app manda algo que el servidor no atiende. Actualizá la app y reintentalo.',
  'sync.tabla_desconocida': 'Esta versión de la app manda algo que el servidor no atiende. Actualizá la app y reintentalo.',
};

/**
 * Un changeset apartado, con las dos salidas que tiene: reintentarlo o descartarlo.
 *
 * Descartar pide dos toques, igual que resolver un conflicto. No es una formalidad: lo que se
 * descarta es trabajo capturado en el campo y no hay forma de recuperarlo.
 */
function QuarantineRow({ q }: { q: QuarantineItem }) {
  const T = useTheme();
  const styles = useStyles(makeStyles);
  const sync = useSync();
  const [confirming, setConfirming] = useState(false);

  // El contenido en palabras, que es cómo la persona reconoce su propio trabajo. El `seq` queda
  // como último recurso: un changeset sin operaciones descriptibles no debería existir, pero si
  // existe tiene que poder mostrarse igual.
  const resumen = q.contenido.length ? q.contenido.map((c) => c.summary).join(' · ') : `Captura ${q.seq}`;
  const tag = q.contenido.find((c) => c.tag)?.tag;

  function descartar() {
    if (!confirming) {
      setConfirming(true);
      setTimeout(() => setConfirming(false), 3000);
      return;
    }
    sync.discardQuarantined(q.seq);
  }

  return (
    <View style={styles.conflictRow}>
      <Ionicons name="remove-circle-outline" size={18} color={T.danger} style={{ marginTop: T.space['0.5'] }} />
      <View style={{ flex: 1, gap: T.space['0.5'] }}>
        <Text style={{ fontSize: T.type.body, fontWeight: '600', color: T.ink }}>
          {resumen}
          {tag ? ` · caravana ${tag}` : ''}
        </Text>
        <Text style={{ fontSize: T.type.label, color: T.ink2 }}>{q.title}</Text>
        {q.detail ? <Text style={{ fontSize: T.type.label, color: T.ink2 }}>{q.detail}</Text> : null}
        {QUE_HACER[q.code] ? (
          <Text style={{ fontSize: T.type.caption, color: T.ink3 }}>{QUE_HACER[q.code]}</Text>
        ) : null}
        <Text selectable style={{ fontSize: T.type.caption, color: T.ink3 }}>
          Rechazado el {new Date(q.at).toLocaleString('es-AR')} · {q.code}
        </Text>
        <View style={{ flexDirection: 'row', gap: T.space['2'], marginTop: T.space['1'] }}>
          {/* Reintentar funciona sin señal: vuelve a la cola y sube cuando haya. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Reintentar ${resumen}`}
            onPress={() => sync.retryQuarantined(q.seq)}
            style={styles.resolveBtn}
          >
            <Text style={{ fontSize: T.type.caption, fontWeight: '600', color: T.ink2 }}>Reintentar</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={confirming ? `Confirmar que se descarta ${resumen}` : `Descartar ${resumen}`}
            onPress={descartar}
            style={[styles.resolveBtn, confirming && { borderColor: T.danger }]}
          >
            <Text style={{ fontSize: T.type.caption, fontWeight: '600', color: confirming ? T.danger : T.ink2 }}>
              {confirming ? '¿Descartar para siempre?' : 'Descartar'}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function ConflictRow({ c, onResolved }: { c: ServerConflict; onResolved: () => void }) {
  const T = useTheme();
  const styles = useStyles(makeStyles);
  const sync = useSync();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  async function resolve() {
    if (!confirming) {
      setConfirming(true);
      setTimeout(() => setConfirming(false), 3000);
      return;
    }
    setBusy(true);
    const ok = await sync.resolveConflict(c.id);
    setBusy(false);
    if (ok) onResolved();
  }

  return (
    <View style={styles.conflictRow}>
      <Ionicons name="alert-circle-outline" size={18} color={T.warning} style={{ marginTop: T.space['0.5'] }} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: T.type.body, fontWeight: '600', color: T.ink }}>
          {CONFLICT_LABEL[c.conflict_type] ?? c.conflict_type}
          {c.tag ? ` · caravana ${c.tag}` : ''}
        </Text>
        <Text style={{ fontSize: T.type.label, color: T.ink2, marginTop: T.space['0.5'] }}>{c.detail}</Text>
      </View>
      <Pressable accessibilityRole="button" onPress={resolve} disabled={busy} style={[styles.resolveBtn, confirming && { borderColor: T.warning }]}>
        <Text style={{ fontSize: T.type.caption, fontWeight: '600', color: confirming ? T.warning : T.ink2 }}>
          {busy ? '…' : confirming ? '¿Confirmar?' : 'Resolver'}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * Las fotos esperando señal (B-04).
 *
 * Tarjeta propia y NO sumada a «Pendiente de subir», aunque las dos sean colas que drenan: los
 * changesets viajan juntos en un push y las fotos van de a una contra `media`, con su propio
 * techo. Un solo número para las dos no correspondería a ninguna.
 *
 * Aparece solo si hay algo. Una tarjeta que dice «ninguna» todos los días entrena a ignorarla.
 */
function FotosEnCola() {
  const T = useTheme();
  const styles = useStyles(makeStyles);
  const sync = useSync();
  const cola = useColaDeFotos();
  const rechazadas = cola.fotos.filter((f) => f.estado === 'rechazada');

  if (cola.fotos.length === 0) return null;

  return (
    <Card>
      <Text style={styles.cardTitle}>
        Fotos esperando señal ({cola.pendientes}
        {rechazadas.length ? ` · ${rechazadas.length} rechazada${rechazadas.length === 1 ? '' : 's'}` : ''})
      </Text>
      <Text style={{ fontSize: T.type.caption, color: T.ink3, marginBottom: T.space['2'] }}>
        Las fotos no viajan en la cola de sincronización: suben de a una cuando hay señal. Ocupan{' '}
        {describirBytes(cola.bytesUsados)} de {describirBytes(TECHO_BYTES)} reservados en el teléfono.
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: T.space['2'] }}>
        {cola.fotos.map((f) => (
          <MiniaturaEnEspera key={f.id} foto={f} />
        ))}
      </ScrollView>
      {cola.aviso ? (
        <Text style={{ fontSize: T.type.caption, color: T.warning, marginTop: T.space['2'] }}>{cola.aviso}</Text>
      ) : null}
      {rechazadas.map((f) => (
        <FotoRechazada key={f.id} foto={f} />
      ))}
      {cola.pendientes > 0 && (
        <View style={{ marginTop: T.space['2.5'] }}>
          <Button
            label={cola.subiendo ? 'Subiendo…' : 'Subir fotos ahora'}
            onPress={() => cola.drenar()}
            disabled={cola.subiendo || sync.offlineSim}
          />
        </View>
      )}
    </Card>
  );
}

export default function SyncScreen() {
  const T = useTheme();
  const styles = useStyles(makeStyles);
  const sync = useSync();
  const [conflicts, setConflicts] = useState<ServerConflict[] | null>(null);
  const [conflictsError, setConflictsError] = useState('');
  const [crashes, setCrashes] = useState<CrashRecord[]>([]);
  const pending = sync.pendingDetail();
  const apartados = sync.quarantineDetail();
  // Sin `extra`: el efecto de abajo ya depende de `sync.lastSyncAt`, que el sync actualiza, así que
  // los conflictos se recargan solos cuando el gesto termina.
  const refreshControl = useSyncRefresh();

  const load = useCallback(async () => {
    setConflictsError('');
    const res = await sync.fetchConflicts();
    if (Array.isArray(res)) setConflicts(res.filter((c) => !c.resolved_at));
    else {
      setConflicts(null);
      setConflictsError(res.error);
    }
  }, [sync]);

  useEffect(() => {
    // Carga asíncrona: el `setState` ocurre DESPUÉS del primer `await`, no mientras corre el
    // efecto. La regla no puede ver a través del await y lo reporta igual.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load, sync.lastSyncAt, sync.offlineSim]);

  // Los fallos viven fuera del motor de sync (ver crash-store): se leen aparte, una sola vez.
  useEffect(() => {
    leerFallos().then(setCrashes);
  }, []);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: T.canvas }}>
      <ScrollView refreshControl={refreshControl} contentContainerStyle={{ padding: T.space['4'], gap: T.space['3'] }}>
        <Pressable accessibilityRole="button" onPress={() => router.back()} style={{ flexDirection: 'row', alignItems: 'center', gap: T.space['1'] }}>
          <Ionicons name="chevron-back" size={16} color={T.ink2} />
          <Text style={{ fontSize: T.type.body, color: T.ink2 }}>Volver</Text>
        </Pressable>
        <Text style={{ fontSize: T.type.title, fontWeight: '700', color: T.ink }}>Sincronización</Text>

        {/*
          Antes que la cola: si el disco no acepta escrituras, el número de la cola de abajo es
          optimista — hay capturas que solo están en memoria. Acá va el motivo técnico completo,
          que es lo que sirve cuando alguien llama a pedir ayuda.
        */}
        {sync.falloDePersistencia && (
          <Card>
            <Text style={[styles.cardTitle, { color: T.danger }]}>No se está pudiendo guardar en el teléfono</Text>
            <Text style={{ fontSize: T.type.body, color: T.ink2, marginTop: T.space['1'] }}>
              Fallaron {sync.falloDePersistencia.fallos}{' '}
              {sync.falloDePersistencia.fallos === 1 ? 'escritura' : 'escrituras'} en la base local. Lo capturado
              en esta sesión se ve en pantalla, pero puede no estar guardado: sincronizá antes de cerrar la app.
              La causa habitual es falta de espacio en el teléfono.
            </Text>
            <Text style={{ fontSize: T.type.label, color: T.ink3, marginTop: T.space['1'] }}>
              {sync.falloDePersistencia.detalle}
            </Text>
          </Card>
        )}

        {/*
          Antes de la cola y no después: esto es lo único de esta pantalla que ESPERA UNA DECISIÓN.
          La cola de abajo se drena sola; esto no se mueve hasta que alguien lo toque.

          Solo aparece si hay algo, como la tarjeta de fallos: una que dice «ninguno» todos los
          días entrena a ignorarla, y ésta tiene que llamar la atención el día que no está vacía.
        */}
        {apartados.length > 0 && (
          <Card>
            <Text style={[styles.cardTitle, { color: T.danger }]}>Apartado sin subir ({apartados.length})</Text>
            <Text style={{ fontSize: T.type.caption, color: T.ink3, marginBottom: T.space['2'] }}>
              El servidor rechazó esto y no lo va a aceptar por reintentarlo igual, así que salió de la cola
              para que el resto sí suba. Queda acá hasta que vos decidas — nada se descarta solo. Ojo: en el
              teléfono lo seguís viendo cargado, pero el servidor no lo tiene.
            </Text>
            {apartados.map((q) => (
              <QuarantineRow key={q.seq} q={q} />
            ))}
          </Card>
        )}

        <Card>
          <Text style={styles.cardTitle}>Pendiente de subir ({pending.length})</Text>
          {pending.length === 0 ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: T.space['1.5'], paddingVertical: T.space['1.5'] }}>
              <Ionicons name="checkmark-circle" size={16} color={T.success} />
              <Text style={{ fontSize: T.type.body, color: T.ink2 }}>Todo al día — nada en cola.</Text>
            </View>
          ) : (
            pending.map((p, i) => (
              <View key={i} style={styles.pendingRow}>
                <Ionicons name="cloud-upload-outline" size={15} color={T.warning} />
                <Text style={{ fontSize: T.type.body, color: T.ink, flex: 1 }}>{p.summary}</Text>
                {p.tag && <Text style={{ fontFamily: 'monospace', fontSize: 12, color: T.ink2 }}>{p.tag}</Text>}
              </View>
            ))
          )}
          {pending.length > 0 && (
            <View style={{ marginTop: T.space['2.5'] }}>
              <Button label={sync.syncing ? 'Sincronizando…' : 'Subir ahora'} onPress={() => sync.syncNow()} disabled={sync.syncing || sync.offlineSim} />
            </View>
          )}
        </Card>

        <FotosEnCola />

        <Card>
          <Text style={styles.cardTitle}>Conflictos en revisión {conflicts ? `(${conflicts.length})` : ''}</Text>
          <Text style={{ fontSize: T.type.caption, color: T.ink3, marginBottom: T.space['2'] }}>
            El sistema converge solo; lo irresoluble queda acá — nunca se descartan datos en silencio.
          </Text>
          {conflictsError ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: T.space['1.5'], paddingVertical: T.space['1.5'] }}>
              <Ionicons name="cloud-offline-outline" size={16} color={T.ink3} />
              <Text style={{ fontSize: T.type.body, color: T.ink3, flex: 1 }}>{conflictsError}</Text>
            </View>
          ) : conflicts === null ? (
            <Text style={{ fontSize: T.type.body, color: T.ink3, paddingVertical: T.space['1.5'] }}>Cargando…</Text>
          ) : conflicts.length === 0 ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: T.space['1.5'], paddingVertical: T.space['1.5'] }}>
              <Ionicons name="checkmark-circle" size={16} color={T.success} />
              <Text style={{ fontSize: T.type.body, color: T.ink2 }}>Sin conflictos abiertos.</Text>
            </View>
          ) : (
            conflicts.map((c) => <ConflictRow key={c.id} c={c} onResolved={load} />)
          )}
        </Card>

        {/*
          Solo aparece si hubo fallos: una tarjeta que dice «ninguno» todos los días entrena a
          ignorarla, y esta tiene que llamar la atención justamente el día que no está vacía.
          El texto es seleccionable porque así es como va a llegar desde el campo — copiado y
          pegado en un mensaje.
        */}
        {crashes.length > 0 && (
          <Card>
            <Text style={styles.cardTitle}>Fallos de la app ({crashes.length})</Text>
            <Text style={{ fontSize: T.type.caption, color: T.ink3, marginBottom: T.space['2'] }}>
              La app se trabó y se recuperó. Nada de esto afecta lo que está en cola. Copiá el detalle si hay que
              reportarlo.
            </Text>
            <Text selectable style={{ fontFamily: 'monospace', fontSize: 11, color: T.ink2 }}>
              {formatCrashes(crashes)}
            </Text>
            <View style={{ marginTop: T.space['2.5'] }}>
              <Button
                label="Borrar registro de fallos"
                onPress={() => {
                  borrarFallos().then(() => setCrashes([]));
                }}
              />
            </View>
          </Card>
        )}

        <Text style={{ fontSize: T.type.caption, color: T.ink3, textAlign: 'center' }}>
          Último sync: {sync.lastSyncAt ? new Date(sync.lastSyncAt).toLocaleString('es-AR') : 'nunca'} · {sync.storageEngine}
        </Text>
        {/* El identificador del dispositivo: sin esto, un reporte desde el campo no se puede atar a nada. */}
        {sync.serverDeviceId && (
          <Text selectable style={{ fontSize: T.type.caption, color: T.ink3, textAlign: 'center', fontFamily: 'monospace' }}>
            Dispositivo {sync.serverDeviceId}
          </Text>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const makeStyles = (T: Theme) =>
  StyleSheet.create({
  cardTitle: { fontSize: T.type.subheading, fontWeight: '600', color: T.ink, marginBottom: T.space['2'] },
  pendingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: T.space['2'],
    paddingVertical: 7,
    borderTopWidth: 1,
    borderTopColor: T.borderSubtle,
  },
  conflictRow: {
    flexDirection: 'row',
    gap: T.space['2'],
    paddingVertical: T.space['2'],
    borderTopWidth: 1,
    borderTopColor: T.borderSubtle,
  },
  resolveBtn: {
    borderWidth: 1,
    borderColor: T.borderStrong,
    borderRadius: T.radiusSm,
    paddingHorizontal: T.space['2.5'],
    paddingVertical: T.space['1.5'],
    alignSelf: 'center',
  },
});
