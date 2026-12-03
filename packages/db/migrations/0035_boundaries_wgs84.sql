-- Los potreros pasan a coordenadas geográficas reales (ADR-0018).
--
-- Hasta acá `paddocks.boundary` guardaba las coordenadas de un LIENZO ABSTRACTO: el editor de la
-- web dibujaba sobre un canvas de 1000×700 unidades a 3 m por unidad, sin mapa de fondo. Ese
-- modelo no podía representar lo que devuelve un GPS ni dibujarse sobre una imagen satelital, que
-- son las dos cosas que el producto necesita.
--
-- POR QUÉ SE DESCARTAN Y NO SE CONVIERTEN. Un lienzo abstracto no tiene ubicación: no existe la
-- transformación correcta a la Tierra. Cualquier conversión sería inventar dónde está la finca, y
-- un potrero puesto en el lugar equivocado es peor que un potrero sin dibujo — el segundo se nota,
-- el primero no.
--
-- SE CONSERVA EL POTRERO Y SU SUPERFICIE. Solo se pierde el contorno. El potrero sigue existiendo
-- con su nombre, su tipo de pastura, sus lotes y sus hectáreas, que pasan a ser una superficie
-- declarada — exactamente el estado de un potrero que todavía no se dibujó, que el sistema ya
-- sabe manejar.
--
-- El criterio es el rango terrestre, no una lista de filas: longitud entre -180 y 180, latitud
-- entre -90 y 90. Una geometría que ya esté en coordenadas reales NO se toca, así que la
-- migración es segura si alguien se adelantó a cargar una de verdad.

UPDATE "paddocks"
SET "boundary" = NULL,
    "updated_at" = now()
WHERE "boundary" IS NOT NULL
  -- Defensa ante un jsonb con otra forma: sin esto, jsonb_array_elements aborta la migración.
  AND jsonb_typeof("boundary" -> 'coordinates' -> 0) = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements("boundary" -> 'coordinates' -> 0) AS punto
    WHERE jsonb_typeof(punto) = 'array'
      AND jsonb_array_length(punto) >= 2
      AND jsonb_typeof(punto -> 0) = 'number'
      AND jsonb_typeof(punto -> 1) = 'number'
      AND (
        (punto ->> 0)::numeric NOT BETWEEN -180 AND 180
        OR (punto ->> 1)::numeric NOT BETWEEN -90 AND 90
      )
  );

COMMENT ON COLUMN "paddocks"."boundary" IS
  'GeoJSON Polygon con coordenadas WGS84 reales, en orden [longitud, latitud]. Se guarda como jsonb y no como geography: no hay consultas espaciales y PGlite no soporta PostGIS (ADR-0018). La superficie se deriva en packages/domain.';
