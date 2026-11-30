# ModelApp 3D

Aplicación de escritorio de modelado 3D estilo SketchUp para Windows: React 19 + Three.js en el
renderer, Electron como contenedor, motor geométrico B-Rep propio en TypeScript. Toda la interfaz
y los mensajes al usuario están en **español**; los identificadores de código, en inglés.

> Mantén este archivo al día: si añades un módulo, una herramienta o cambias una invariante del
> modelo, actualiza la sección correspondiente en el mismo cambio.
>
> `CLAUDE.md` y `AGENTS.md` (la misma guía para otros agentes) deben ser **idénticos**: cualquier
> cambio en uno se copia tal cual al otro en el mismo commit. `npm test` falla si difieren
> (`src/__tests__/agentsDoc.test.ts`).

## Flujo de trabajo: commit tras cada cambio (obligatorio)

Todo cambio en el proyecto (código, configuración, tests, documentación, iconos…) se cierra
**siempre con un commit automático**, sin esperar a que se pida:

1. Termina el cambio y verifica: `npx tsc --noEmit -p .` y `npm test` deben pasar (si el cambio
   es visible, compruébalo también en la vista previa).
2. Haz el commit justo después, uno por cambio lógico (no acumules trabajo sin confirmar).
3. Mensaje en español y descriptivo:
   - Título corto en imperativo o nominal que diga qué cambia (≤ 72 caracteres).
   - Línea en blanco y cuerpo con qué se ha hecho, por qué y cualquier limitación o efecto
     secundario relevante.
4. Incluye solo los archivos de ese cambio. Si hay cambios ajenos sin confirmar (de otra sesión
   o del usuario), no los mezcles: avisa y pregunta.
5. No se confirman artefactos generados (`dist/`, `release/`, `node_modules/`) ni secretos.
6. Haz los commits directamente en `main` salvo que se indique lo contrario. No hagas `push` ni
   fusiones sin que se pida.

**Versión del .exe:** cada `npm run build:win` sube antes la versión de parche (script
`prebuild:win` → `npm version patch --no-git-tag-version`; p. ej. 1.0.0 → 1.0.1) en
`package.json` y `package-lock.json`, y electron-builder la usa en el instalador y el .exe. Tras
generar el ejecutable, confirma esos dos archivos con el mensaje `Versión X.Y.Z`. Para un salto
menor o mayor, ejecuta antes `npm version minor --no-git-tag-version` (o `major`) y después
`build:win` sumará el parche sobre ella. No cambies la versión a mano en otros sitios.

## Comandos

| Tarea | Comando |
|---|---|
| Web en desarrollo (puerto 5173, strictPort) | `npm run dev:web` |
| Electron + Vite en desarrollo | `npm run dev` |
| Tests (Vitest: motor + sincronía CLAUDE.md/AGENTS.md) | `npm test` |
| Comprobar tipos | `npx tsc --noEmit -p .` |
| Build web | `npm run build` |
| Instalador Windows (NSIS + portable en `release/`; sube la versión) | `npm run build:win` |

La vista previa del navegador usa la configuración `web` de `.claude/launch.json`.
El icono se genera con `python build/make_icon.py` (requiere Pillow): escribe `build/icon.png`,
`build/icon.ico` (instalador y .exe), `electron/icon.ico` (ventana) y `public/favicon.png`.
`dist/` y `release/` son artefactos generados: no editarlos.

## Estructura

```
electron/            main.cjs (ventana, diálogos de archivo vía IPC), preload.cjs (window.electronAPI),
                     dev-launcher.cjs (espera a Vite y lanza Electron)
src/main.tsx         punto de entrada React
src/App.tsx          estado global: modelo, selección, deshacer/rehacer (snapshots), atajos de
                     teclado, captura numérica al VCB, abrir/guardar/exportar, menú contextual
src/engine/          núcleo sin dependencias de UI (testeable en Node)
  types.ts           Vec3, Vertex, Edge, Face, Group, ModelSnapshot, ToolId, InferenceResult…
  math.ts            álgebra vectorial (add3, sub3, cross3, normalize3…), planos, polígonos 2D,
                     formatLength / parseSingleMeasurement (unidades m/cm/mm)
  model.ts           BRepModel: vértices/aristas/caras/grupos, addEdge con auto-cara,
                     reconstrucción de caras por plano, weldAndCleanup, serialización
  dcel.ts            extracción de caras planas (con agujeros) de un grafo 2D por medias aristas
  pushPull.ts        Empujar/Tirar: deslizamiento puro, extrusión, empuje parcial (escalón)
                     y perforación pasante
  offset.ts          Equidistancia en una cara
  chamfer.ts         Chaflán recto y redondeado de una arista entre dos caras. Si un extremo
                     llega a un bisel previo (raíles con `bevel` = id de la operación) une ambos
                     en inglete por el plano diagonal de la esquina. La tercera arista de una
                     esquina recta con dos biseles iguales se remata con una esfera (o triángulo)
                     y fuerza la misma medida (`plan.adjusted`)
  smoothing.ts       normales por vértice para caras con aristas `smooth`
  revolve.ts         revolución de una cara alrededor de un eje (360° o parcial con tapas),
                     sustituye el perfil y suelda los anillos. `revolveAxisProblem` rechaza
                     perfiles que cruzan el eje o ejes perpendiculares al perfil
  transforms.ts      mover / rotar / escalar / borrar selección (actualiza las curvas afectadas)
  curves.ts          curvas (círculo/polígono y arco): validar (`getCurveLayout`), registrar al
                     dibujar (`attachCurve`), cambiar segmentos (`setCurveSegments`, también en
                     extrusiones simples) y transformar
  inference.ts       motor de inferencias (puntos finales, medios, ejes, caras, continuidad y
                     perpendicular de aristas/guías) y picking de caras
  screenCache.ts     proyección cacheada de vértices a pantalla (picking rápido)
  triangulate.ts     triangulación de caras (con huecos) mediante earcut; la comparten la
                     exportación y las operaciones de sólidos
  exporters.ts       exportación OBJ / STL / GLB (STL y OBJ en milímetros, GLB en metros)
  importers.ts       importación de mallas (OBJ/STL/GLB…) al B-Rep (STL y OBJ en milímetros,
                     GLB en metros); cada importación se envuelve automáticamente en un objeto
  groups.ts          utilidades de selección de objetos: añadir/quitar grupo, expandir el
                     cuadro de selección y deducir objetos seleccionados
  intersect.ts       intersección de caras (Intersect Faces): corta caras no coplanares, imprime
                     contornos coplanares y divide las caras afectadas por contexto de objeto
  solidTools.ts      operaciones booleanas sobre objetos cerrados: unir (envolvente exterior),
                     restar, recortar, intersecar y dividir; valida el resultado antes de aplicarlo
  planeCut.ts        corte de un objeto cerrado por un plano: cortador de semiespacio, split,
                     separación de las mitades y nombres «Pieza (1)» / «Pieza (2)»
  joints.ts          uniones entre piezas: contacto entre caras enfrentadas, generación del macho
                     y la hembra (clavija, espiga cilíndrica/rectangular y cola de milano) y
                     aplicación con unión/resta y validación por volumen
  materials.ts       materiales integrados; presets.ts: escenas de plantilla
  __tests__/         kernel, chamfer, groups, orientation, math, curves, intersect,
                     solidTools, planeCut, joints y triangulate (*.test.ts)
src/__tests__/       agentsDoc.test.ts: comprueba que CLAUDE.md y AGENTS.md son idénticos
src/viewport/
  ViewportManager.ts escena Three.js: mallas por material, aristas/perfiles, overlays de
                     previsualización, capa de selección; caché por fingerprint
  CameraController.ts cámara orbital, rayos desde NDC, proyección a pantalla
  sceneFingerprint.ts hash de la geometría para saber cuándo reconstruir mallas
  ProceduralTextures.ts texturas procedurales de los materiales
  tools/             herramientas interactivas (ver abajo)
src/ui/              componentes React: TopMenuBar, LeftToolbar, RightPanels, MeasurementsBox
                     (VCB), StatusBar, SearchPalette (Ctrl+K), ContextMenu, SolidToolsDialog,
                     UnsavedChangesDialog, Icons, toolCursors
src/styles/app.css   estilos globales
```

## Modelo de datos (invariantes)

- `Face.outerLoop` es **CCW respecto a `face.normal`**; cada agujero en `holes` es **CW**. Con esa
  convención el interior de la cara queda siempre a la izquierda del sentido de recorrido.
- Las normales de un sólido cerrado deben apuntar **hacia fuera** (cara frontal = `frontMaterial`).
  `reverseFace` invierte normal y bucles a la vez. Las caras creadas por `rebuildFacesInPlane`
  toman una normal según el plano, no según el sólido: quien las cree debe orientarlas
  (ver `orientWallOutward` en pushPull.ts).
- Una arista se identifica por sus dos vértices; no hay medias aristas persistentes. Las caras
  referencian vértices, no aristas: tras cambiar bucles hay que crear/borrar las aristas a mano
  (`ensureEdgeBetween`) y llamar a `cleanupUnusedVertices` / `pruneGroups`.
- `Edge.soft` oculta la línea; `Edge.smooth` además suaviza el sombreado. Cualquier campo nuevo que
  afecte al render debe entrar en `computeSceneFingerprint`, o la vista no se refrescará.
- `findEdgeBetween` y `getFacesForEdge` recorren todo el modelo (O(n)): en bucles grandes
  construir mapas locales.
- Los grupos (`EntityGroup`) son los **objetos** de la interfaz: guardan ids de aristas/caras y
  se manipulan como una unidad. Al crear entidades derivadas de una agrupada, añadirlas al grupo
  (`getGroupForEntity`). `SelectionState.groups` debe mantenerse junto a los ids de sus miembros.
- Pulsar, seleccionar con cuadro o hacer doble/triple clic sobre cualquier miembro de un objeto
  selecciona el objeto completo (`groups.ts`); el inverso es explotarlo (`explodeGroup`), que
  suelda de nuevo los vértices aislados.
- Deshacer = snapshot completo (`serialize`) apilado en `App.tsx` cuando una herramienta llama a
  `callbacks.onModelMutated(true)`.
- Curvas (`Curve` en `model.curves`): círculos/polígonos y arcos guardan centro, eje, dirección
  inicial, radio, ángulo y segmentos; sus aristas llevan `Edge.curveId`. El orden de los vértices
  se deduce de la geometría, así que una curva cortada, deformada o con aristas de más/menos deja
  de ser válida (`getCurveLayout` → `null`) y se trata como aristas sueltas; `pruneCurves` (en
  `cleanupUnusedVertices`) elimina las que ya no tienen aristas. Quien mueva vértices de una curva
  entera debe actualizarla antes (`transformCurves`), o dejará de ser válida.

## Curvas

Seleccionar un círculo, polígono o arco (clic en cualquiera de sus aristas) muestra en el panel
Información su radio y un campo **Segmentos** que la regenera (`App.handleSetCurveSegments`).
Funciona con curvas planas y con extrusiones simples (cilindro, prisma, pieza en D o pared curva):
`detectExtrusion` reconoce la copia desplazada de la curva, las aristas que las unen y una cara
lateral de 4 vértices por segmento, y `setCurveSegments` regenera todo junto (base, tapa y
laterales). Si hay más líneas unidas a sus vértices o la pieza no encaja en ese patrón, avisa en la
barra de estado y no cambia nada. Las copias con Ctrl llevan su propia curva; las copias de objetos
completos (`duplicateGroupWithTransform`) todavía no.

## Objetos

Los objetos son `EntityGroup` con semántica de unidad. Comandos:

- **Crear objeto** (`Ctrl+G`, menú Edición, clic derecho o panel Información): agrupa la
  selección actual. Si la selección incluye objetos completos, los fusiona en el nuevo.
- **Explotar objeto** (`Ctrl+Shift+G`, mismos sitios): elimina el objeto, conserva su geometría y
  la vuelve a soldar con el entorno; después deja todos sus elementos seleccionados.
- **Importar** (Ctrl+I, menú Archivo o arrastrar y soltar): toda la geometría importada se crea
  siempre como un objeto con el nombre del archivo, aunque el modelo ya tuviera geometría.

## Intersección de caras

Comando **Intersecar caras** (menú Edición, clic derecho ▸ Intersecar caras y Ctrl+K). Reproduce
el Intersect Faces de SketchUp: no recorta sólidos ni fusiona nada, solo añade aristas donde se
cruzan las caras y divide las caras afectadas para poder borrar después los trozos sobrantes.

- **Con la selección**: interseca entre sí las caras seleccionadas (incluye los objetos completos).
  Necesita al menos dos caras.
- **Con el contexto**: interseca las caras seleccionadas (o la cara sobre la que se hace clic
  derecho) con el resto del modelo.
- **Con el modelo**: interseca todas las caras entre sí.

El comando del menú Edición y la paleta eligen automáticamente: selección con dos o más caras,
contexto con una, modelo sin selección. `intersect.ts` trabaja por contextos de objeto: si dos
caras pertenecen a objetos distintos, cada grupo recibe su propia copia de aristas y vértices, de
modo que los objetos se siguen pudiendo mover por separado. También imprime contornos de caras
coplanares solapadas (por ejemplo, una caja apoyada sobre otra). Las caras nuevas heredan normal
y materiales, conservan la convención CCW/CW y se añaden a `EntityGroup.faceIds` junto con las
aristas nuevas. Tras la operación se limpia la selección porque los ids originales pueden haber
desaparecido al dividirse las caras.

Al empujar/tirar una de las caras divididas de una superficie coplanar, los bordes compartidos con
la cara vecina coplanar se quedan en su sitio y reciben una pared nueva; los demás bordes se mueven
con la tapa. Así las caras laterales acompañan al desplazamiento (escalón limpio) en vez de
duplicarse como paredes laterales sobrantes. Un borde cuya cara lateral no contiene la dirección
del empuje (lateral inclinado, chaflán) también recibe su propia pared para no inclinar esa cara,
y la cara lateral entre dos paredes se entalla hasta la tapa (`executeMixedPushPull`).

## Herramientas de sólidos

Comando **Herramientas de sólidos...** (menú Edición, clic derecho y Ctrl+K), disponible con dos o
más objetos seleccionados (o uno seleccionado y otro bajo el clic derecho). Abre un diálogo donde
se eligen el objeto principal y el cortador. Solo opera con objetos (`EntityGroup`) que sean
sólidos cerrados: `isClosedSolid` comprueba que cada arista la compartan exactamente dos caras y
que la superficie sea orientable. Las caras invertidas se aceptan: `orientSolidGroup` las orienta
hacia fuera en la copia de trabajo (las cavidades interiores, hacia dentro) antes de operar.

- **Unir**: envolvente exterior de todos los objetos elegidos; elimina las caras interiores y deja
  un solo objeto.
- **Restar**: quita el cortador del objeto principal y elimina el cortador del modelo.
- **Recortar**: igual que restar, pero conserva el cortador.
- **Intersecar**: conserva únicamente el volumen común.
- **Dividir**: separa el resto del objeto principal, el resto del cortador y la intersección en
  tres objetos distintos.

`solidTools.ts` clona el modelo, ejecuta `intersectFaces` sobre las caras implicadas y clasifica
cada fragmento con un punto interior desplazado a un lado de la cara: hacia fuera para unir y hacia
dentro para el resto de operaciones. La pertenencia al otro sólido se resuelve con el ángulo sólido
de sus triángulos (soporta objetos no convexos y cavidades), no con rayos. Los polígonos resultantes
se validan (superficie cerrada y volumen) antes de tocar el modelo real; después se importan con
`importRawFaces`, se crean los objetos, se sueldan y se fusionan las caras coplanares. Si algo falla,
el modelo se restaura desde el snapshot de seguridad y no se pierde nada. Al terminar se seleccionan
los objetos resultado. Las paredes que el cortador deja en un hueco muestran su material frontal hacia el hueco.
Las operaciones no conservan curvas, guías ni el suavizado de las aristas de
los objetos originales: el resultado es geometría B-Rep nueva.

## Impresión 3D: cortar por plano

Herramienta **Cortar por plano** (`cut`, menú contextual y Ctrl+K). Parte objetos cerrados en
dos piezas imprimibles. La normal del plano sale de la cara bajo el cursor; las flechas la fijan a
X/Y/Z. El primer clic fija un punto del plano y el VCB acepta `desplazamiento` o
`desplazamiento;separación` (por ejemplo `-30cm;10mm`); Enter aplica y un segundo clic también.
La separación por defecto es 10 mm; `0` deja las dos mitades en su sitio. Se corta el objeto bajo
el cursor si no está seleccionado y, si no, los objetos seleccionados al activar la herramienta
(el primer clic los fija). Tras un corte las mitades quedan seleccionadas, pero el siguiente corte
es el de la pieza señalada. Escape con el plano fijado vuelve a orientarlo; sin plano, vuelve a
Seleccionar.

`planeCut.ts` valida `isClosedSolid` y que haya vértices a ambos lados del plano, construye una caja
temporal que cubre el semiespacio positivo con margen sobre el bbox, ejecuta `split` de
`solidTools.ts`, descarta el resto del cortador y nombra las mitades «Pieza (1)» y «Pieza (2)». La
segunda mitad se reimporta desplazada `gap` a lo largo de la normal para que las caras del corte
queden visibles y se puedan pulsar. Con varios objetos seleccionados se corta cada uno con el mismo
plano y se informa de los que no se han podido cortar sin impedir el resto. Las booleanas no
conservan curvas, guías ni suavizado: el resultado es geometría B-Rep nueva y las caras del corte
quedan planas; los cilindros y polígonos se facetán según sus segmentos.

## Impresión 3D: uniones entre piezas

`joints.ts` implementa encajes entre dos objetos cerrados. `findJointContact(model, faceA,
faceB)` valida que las caras son de objetos distintos, paralelas, con normales opuestas y en
contacto o separadas a lo largo de la normal (tolerancia `1e-4`), y devuelve el sistema de
referencia (origen en A, normal A→B, base `u`/`v`) y la separación. Las piezas que se solapan se
rechazan.

`generateJointGeometry` crea el macho y la hembra con los parámetros tipo, tamaño (diámetro o
ancho), profundidad, holgura por lado (0,2 mm por defecto), chaflán, segmentos y giro alrededor
de la normal. Tipos: `loosePin` (clavija suelta), `dowel` (espiga cilíndrica con plano antigiro
opcional), `rect` (espiga rectangular) y `dovetail` (cola de milano: sección trapezoidal que se
inserta a lo largo de la normal, así que funciona como espiga antigiro y no traba como una cola
de milano deslizante). La hembra es el macho agrandado con la holgura mediante un desfase
paralelo de la sección (`offsetConvexSection`), así que la holgura es igual en todos los lados,
también en los inclinados y junto al plano antigiro, que se recorta como una cuerda real del
polígono. Las claves de vértices de las booleanas se cuantizan a 0,1 mm (`QUANT` en
`solidTools.ts`): un lado más corto se funde y deja la superficie abierta, por eso el recorte
antigiro quita los vértices del círculo demasiado cercanos al corte. Para que las booleanas sean fiables en piezas de pocos milímetros, la
entrada se resuelve como un escalón recto más ancho (chaflán de la boca) y el agujero principal,
restados como dos cilindros/prismas rectos. El sólido `female` que se devuelve es la suma de ambos
para la previsualización y el volumen esperado.

`applyJoint` une el macho a A (`union`) y resta la hembra a B (`subtract`); la clavija suelta
resta un agujero en A y otro en B y crea la clavija como objeto aparte. Cada resta se valida
contra el volumen esperado: si lo quitado no coincide (el agujero atraviesa la pieza) se restaura
el snapshot y se avisa «La unión atraviesa la pieza: reduce la profundidad». La holgura por lado
se aplica en las dos dimensiones del encaje y también en el fondo: cada agujero es `clearance` más
profundo que el macho (o la clavija), para que las caras de contacto asienten aunque haya rebabas;
la comprobación de que no atraviesa la pieza incluye esa holgura. Las caras de entrada pueden quedar escalonadas por
la aproximación del chaflán. Los encajes a presión y las roscas no están soportados.

Los umbrales de volumen y área de las booleanas (`solidTools.ts`, `intersect.ts`, `dcel.ts`,
`model.weldAndCleanup`) son deliberadamente pequeños (`EPS³`, `1e-12` m²) para admitir piezas de
impresión de pocos milímetros; un cubo de 20 mm no debe rechazarse por su volumen.

### Herramienta Unión

**Unión entre piezas** (`joint`, barra «Más herramientas», clic derecho y Ctrl+K) sigue el flujo:
1. Clic en una cara de la pieza A.
2. Clic en la cara enfrentada de B; se valida con `findJointContact` y cualquier problema se
   explica en la barra de estado.
3. Clic en el punto del encaje sobre A, con las inferencias habituales; el punto se proyecta
   sobre B a lo largo de la normal.
4. Movimiento del ratón para girar el encaje alrededor de la normal (Mayús ajusta a 15°) o
   flechas para alinearlo con X/Y/Z. Enter o clic aplica como un único paso de deshacer.

La vista previa dibuja en discontinuo las aristas del macho (azul), la hembra (rojo) y, en la
clavija suelta, el agujero de A y la clavija (naranja). El panel **Unión entre piezas** de
`RightPanels` edita tipo, tamaño, profundidad, holgura por lado, chaflán y segmentos; los valores
se guardan en `localStorage` (`modelapp.jointSettings`) con try/catch. El VCB acepta
`tamaño;profundidad` (por ejemplo `8;10`) con las unidades del modelo. Al terminar se seleccionan
los objetos resultado y la herramienta queda lista para otra unión con las mismas medidas.

Rendimiento medido en el motor: una malla cerrada de 1.200 triángulos se corta por plano en
~0,4 s y una de 4.800 triángulos en ~8 s; las booleanas con mallas muy teseladas (decenas de
miles de triángulos) pueden tardar minutos, así que conviene simplificar o agrupar por zonas antes
de cortar o unir. La prueba de flujo corta una caja, aplica los cuatro tipos sobre las dos mitades
y exporta STL válidos (incluida la clavija suelta con tres objetos). En la vista previa se comprobaron la activación de la herramienta, el panel de
medidas, la selección de la cara A y la validación del contacto.

## Herramientas interactivas

Cada herramienta implementa `ModelingTool` (`tools/ToolContext.ts`): `onPointerDown/Move/Up`,
opcionalmente `onDoubleClick`, `onVCBSubmit` (texto del cuadro de medidas), `onEnter` (Enter sin
medida escrita), `cancel`, `activate`, `deactivate`. Reciben un `ToolContext` con el modelo, la
selección, el viewport y callbacks (`onModelMutated`, `onStatusChange`, `onVCBChange`…).
Previsualizar con `ctx.setOverlay(createEmptyOverlay() + previewEdges/previewQuads/previewLoop)`.
Helpers de picking: `pickEdgeNearScreen`, `pickFaceAtNDC`, `pickGuideNearScreen`.

Plano de dibujo de rectángulo, círculo/polígono y arco: la cara bajo el cursor si la hay; si no,
el plano de ejes por el origen que la cámara ve más de frente (`viewAlignedAxisNormal` en
`math.ts`, vía `getConstraintPlane`). Tras el primer clic el plano queda fijo por ese punto.

Con un anclaje activo (`getAnchor`: segundo punto de Línea, Medir, Mover, eje de Revolución…),
`runInference` toma también como líneas clave las direcciones de las aristas y guías que terminan
o pasan por el anclaje. Cada dirección ofrece su prolongación (discontinua roja para aristas o
gris para guías, con `Continuación de arista` / `Continuación de guía`) y su perpendicular en el
plano de la cara o de dibujo (discontinua magenta, `Perpendicular a arista` / `Perpendicular a
guía`). Al acercar el cursor, el punto se engancha a la recta; si no hay cara bajo el cursor se
usa la cara más visible del anclaje. Los ejes X/Y/Z conservan su inferencia y color.

Rotar y el Transportador comparten `resolveRotationAxis` (`ToolContext.ts`): la normal de la
cara solo en su interior (`on_face`, o una guía o intersección de guías sobre la cara); en vértices, aristas, ejes o vacío manda el plano que se ve
de frente. Las flechas (`ctx.axisLock`: ← verde, → rojo, ↑ azul,
↓ libre) lo fijan; al cambiar el bloqueo, `ToolManager` repite el último `pointermove` para
refrescar la previsualización.

Archivos: `SelectTool.ts` (un clic en una arista de una curva selecciona la curva entera),
`DrawTools.ts` (línea, rectángulo, círculo/polígono, arco; los tres últimos registran su curva y
aceptan `Ns` en el VCB, p. ej. `48s`, para el número de lados/segmentos),
`ModifyTools.ts` (borrar, empujar/tirar, equidistancia, mover, rotar, escalar, pintar),
`MeasureTools.ts` (medir, transportador, acotación, orbitar, desplazar, zoom),
`ChamferTool.ts` (chaflán `'chamfer'` y redondeo `'fillet'`), `RevolveTool.ts` (revolución
`'revolve'`: cara de perfil, eje por dos puntos o arista y ángulo), `CutTool.ts` (cortar por
plano: normal de la cara o flechas, punto con el clic, desplazamiento y separación por VCB),
`JointTool.ts` (unión: caras enfrentadas, punto y orientación, panel de medidas), `ToolManager.ts`
(registro y eventos).

**Añadir una herramienta** — tocar todos estos puntos:
1. `ToolId` en `engine/types.ts`.
2. Clase en `viewport/tools/` y alta en la lista de `ToolManager`.
3. Icono en `ui/Icons.tsx` y entrada en `TOOL_ICONS` de `ui/toolCursors.tsx` (es un `Record<ToolId>`:
   si falta, no compila).
4. Botón en `ui/LeftToolbar.tsx` (`PRIMARY_TOOLS` o `EXTRA_TOOLS`) y comando en `ui/SearchPalette.tsx`.
5. Atajo de teclado opcional en el `onKeyDown` de `App.tsx`; menú contextual en `ui/ContextMenu.tsx`.

Teclado: `App.tsx` captura los caracteres `[0-9.,;-]` hacia el VCB y, con una medida a medio
escribir, también letras y espacios (unidades y sufijos como `50cm` o `48s`, en vez de atajos);
Enter llama a `toolManager.submitVCB` y, si no hay medida escrita, a `confirmCurrent` (la
herramienta activa decide si aplica). Las teclas **no** se reenvían a `ModelingTool.onKeyDown` (está
declarado pero no se usa). Formato de VCB habitual: `valor` o `valor;valor` (p. ej.
`radio;segmentos`).

## Convenciones

- TypeScript estricto; vectores siempre como `Vec3` con los helpers de `math.ts` (no Three.js en
  `engine/`). Tolerancia geométrica: `EPS` de `math.ts`.
- El modelo trabaja en metros. STL y OBJ no guardan unidades y se exportan/importan en milímetros
  (la convención de OrcaSlicer, Cura y PrusaSlicer); GLB usa metros (especificación glTF). Al
  añadir un formato de malla, deja explícita la unidad con la que entra y sale.
- Textos visibles al usuario y nombres de tests en español.
- Finales de línea mixtos: algunos archivos usan CRLF (`App.tsx`, `ViewportManager.ts`,
  `ToolManager.ts`, `types.ts`). Respetar el estilo de cada archivo al editar.
- Los tests del motor construyen geometría con `addPolygonFace` + `executePushPull` y validan
  sólidos cerrados, orientación hacia fuera y volumen (teorema de la divergencia); ver
  `__tests__/orientation.test.ts` y `__tests__/chamfer.test.ts` para los helpers.
- Tras un cambio visible, verificar en la vista previa (`web`): dibujar con R (rectángulo, dos
  clics) y P (empujar/tirar), con movimientos de ratón entre clics porque las herramientas
  calculan en `pointermove`.
