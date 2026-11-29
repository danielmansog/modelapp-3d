# ModelApp 3D

Aplicación de escritorio para Windows de modelado 3D por caras y aristas, inspirada en el flujo de trabajo de herramientas tipo SketchUp. Está construida con **React**, **Three.js** y **Electron**, y también puede ejecutarse en el navegador.

## Características

- **Dibujo:** línea, rectángulo, círculo, polígono y arco, con inferencias (puntos finales, puntos medios, ejes).
- **Modificación:** empujar/tirar (push/pull), mover, rotar, escalar, equidistancia (offset), chaflán, redondeo (fillet), borrador y pintura de materiales.
- **Medición:** cinta métrica, transportador y cotas.
- **Navegación:** orbitar, desplazar, zoom y vistas estándar.
- **Estilos de vista:** sombreado con texturas, rayos X, perfiles, ejes, rejilla, guías y sombras con posición solar configurable.
- **Modelos de ejemplo:** casa, pabellón y escalera.
- **Archivos:** formato propio `.skm` (JSON); importación de OBJ, STL y glTF/GLB; exportación a OBJ, STL y GLB.
- Paleta de búsqueda de comandos, menú contextual y cuadro de medidas para introducir valores exactos.

## Requisitos

- [Node.js](https://nodejs.org/) 18 o superior
- npm

## Instalación

```bash
git clone https://github.com/danielmansog/modelapp-3d.git
cd modelapp-3d
npm install
```

## Scripts

| Comando | Descripción |
| --- | --- |
| `npm run dev:web` | Inicia la versión web con Vite en `http://localhost:5173` |
| `npm run dev` | Inicia Vite y Electron en modo desarrollo |
| `npm run build` | Comprueba tipos con TypeScript y genera la build web en `dist/` |
| `npm run start:electron` | Genera la build y abre la app en Electron |
| `npm run build:win` | Crea el instalador NSIS y la versión portable para Windows en `release/` |
| `npm test` | Ejecuta las pruebas con Vitest |

## Estructura del proyecto

```
electron/        Proceso principal de Electron, preload y lanzador de desarrollo
src/
  engine/        Núcleo geométrico: modelo B-Rep/DCEL, push/pull, offset, chaflán,
                 suavizado, transformaciones, materiales, importadores y exportadores
  viewport/      Escena Three.js, cámara, texturas procedurales y herramientas interactivas
  ui/            Componentes React: barras de herramientas, menús, paneles y barra de estado
  styles/        Hojas de estilo
  App.tsx        Componente raíz
```

## Tecnologías

React 19 · Three.js · TypeScript · Vite · Electron · electron-builder · Vitest · earcut
