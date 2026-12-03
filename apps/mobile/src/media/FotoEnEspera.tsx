/**
 * Cómo se ve una foto que todavía no está en el servidor.
 *
 * Vive aparte porque la usan dos pantallas: la ficha del animal (sus fotos) y Sincronización
 * (todas). Que las dos muestren lo mismo no es estética: si una dijera «en espera» y la otra
 * «subida», la persona no tendría forma de saber a cuál creerle.
 */
import { useState } from 'react';
import { Image as ImagenLocal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useStyles, useTheme, type Theme } from '@/useTheme';
import { useColaDeFotos } from './ColaDeFotosContext';
import { QUE_HACER_CON_LA_FOTO, describirBytes, type FotoEnCola } from './cola-de-fotos';

/**
 * La miniatura, con la imagen a la vista.
 *
 * Se dibuja con el `Image` de React Native y no con el de `expo-image`: la imagen es un data URL
 * en base64, y la documentación de `expo-image` para SDK 57 **no dice** que acepte data URIs ni
 * cómo las cachea. El de React Native sí lo documenta. No es un detalle de estilo — una miniatura
 * en blanco acá significa que la persona no puede comprobar qué sacó.
 */
export function MiniaturaEnEspera({ foto }: { foto: FotoEnCola }) {
  const T = useTheme();
  const styles = useStyles(makeStyles);
  const rechazada = foto.estado === 'rechazada';
  return (
    <View
      accessible
      accessibilityLabel={
        rechazada
          ? `Foto rechazada, ${describirBytes(foto.bytes)}: ${foto.motivo ?? 'sin motivo'}`
          : `Foto esperando señal, ${describirBytes(foto.bytes)}`
      }
    >
      <ImagenLocal source={{ uri: foto.dataUrl }} style={styles.miniatura} resizeMode="cover" />
      <View style={[styles.estado, rechazada && { backgroundColor: 'rgba(170,30,30,0.85)' }]}>
        <Ionicons name={rechazada ? 'alert-circle-outline' : 'time-outline'} size={11} color="#fff" />
        <Text style={styles.estadoTexto}>{rechazada ? 'Rechazada' : 'En espera'}</Text>
      </View>
      {/* El borde dice «todavía no está en el servidor» sin tapar la foto. */}
      <View style={[styles.velo, { borderColor: rechazada ? T.danger : T.borderStrong }]} pointerEvents="none" />
    </View>
  );
}

/**
 * Una foto que el servidor no va a aceptar por reintentar: su motivo y las dos salidas.
 *
 * Descartar pide dos toques, igual que un changeset apartado, y por el mismo motivo: es la única
 * acción de esta app que destruye algo que no se puede volver a obtener.
 */
export function FotoRechazada({ foto }: { foto: FotoEnCola }) {
  const T = useTheme();
  const styles = useStyles(makeStyles);
  const cola = useColaDeFotos();
  const [confirmando, setConfirmando] = useState(false);

  function descartar() {
    if (!confirmando) {
      setConfirmando(true);
      setTimeout(() => setConfirmando(false), 3000);
      return;
    }
    cola.descartar(foto.id);
  }

  const queHacer = foto.code ? QUE_HACER_CON_LA_FOTO[foto.code] : undefined;

  return (
    <View style={styles.rechazada}>
      <Ionicons name="alert-circle-outline" size={18} color={T.danger} style={{ marginTop: T.space['0.5'] }} />
      <View style={{ flex: 1, gap: T.space['0.5'] }}>
        <Text style={{ fontSize: T.type.label, fontWeight: '600', color: T.ink }}>
          No se pudo subir ({describirBytes(foto.bytes)})
        </Text>
        {foto.motivo ? <Text style={{ fontSize: T.type.label, color: T.ink2 }}>{foto.motivo}</Text> : null}
        {queHacer ? <Text style={{ fontSize: T.type.caption, color: T.ink3 }}>{queHacer}</Text> : null}
        <View style={{ flexDirection: 'row', gap: T.space['2'], marginTop: T.space['1'] }}>
          {/* Reintentar sirve sin señal: vuelve a la cola y sube cuando haya. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reintentar la subida de esta foto"
            onPress={() => cola.reintentar(foto.id)}
            style={styles.accion}
          >
            <Text style={{ fontSize: T.type.caption, fontWeight: '600', color: T.ink2 }}>Reintentar</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={confirmando ? 'Confirmar que se borra esta foto' : 'Descartar esta foto'}
            onPress={descartar}
            style={[styles.accion, confirmando && { borderColor: T.danger }]}
          >
            <Text style={{ fontSize: T.type.caption, fontWeight: '600', color: confirmando ? T.danger : T.ink2 }}>
              {confirmando ? '¿Borrar la foto?' : 'Descartar'}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const makeStyles = (T: Theme) =>
  StyleSheet.create({
    // Cuadrado: sin texto que escale, el alto fijo es lo correcto para una miniatura.
    miniatura: { width: 92, height: 92, borderRadius: T.radiusSm, backgroundColor: T.borderSubtle },
    estado: {
      position: 'absolute',
      bottom: 6,
      left: 6,
      right: 6,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      backgroundColor: 'rgba(0,0,0,0.65)',
      borderRadius: 8,
      paddingVertical: 2,
    },
    estadoTexto: { fontSize: 10, fontWeight: '600', color: '#fff' },
    velo: { position: 'absolute', top: 0, left: 0, width: 92, height: 92, borderRadius: T.radiusSm, borderWidth: 2 },
    rechazada: {
      flexDirection: 'row',
      gap: T.space['2'],
      marginTop: T.space['2'],
      paddingTop: T.space['2'],
      borderTopWidth: 1,
      borderTopColor: T.borderSubtle,
    },
    accion: {
      minHeight: 36,
      justifyContent: 'center',
      paddingHorizontal: T.space['2'],
      borderRadius: T.radiusSm,
      borderWidth: 1,
      borderColor: T.borderStrong,
    },
  });
