# Visualizador PDDL · Rovers

Depurador visual de planes para el dominio *Rovers* (Actividad 2). Enseña en un mapa el rover, el lander, la batería, los waypoints, los objetivos y las muestras, y reproduce el plan **paso a paso, hacia delante y hacia atrás**. En cada paso muestra qué precondiciones se cumplen, qué efectos añaden o borran hechos, y qué parte del dominio y del problema interviene.

> **No toca tu trabajo.** El visualizador solo **lee** los `.pddl` de `../Desarrollo`; nunca escribe en esa carpeta. Los cambios que pruebes con «Editar borrador» se quedan en el navegador hasta que tú los copies a tu archivo.

**Úsalo en línea:** https://visualizador-pddl.vercel.app (no hace falta instalar nada). Al abrirla por primera vez ya trae cargados el dominio y el problema base; con **Abrir archivos…** cargas los tuyos y con **Ejemplo** vuelves a los de base.

---

## 1. Arrancarlo (con servidor: recomendado)

Necesitas **Node.js 18 o superior** (no hace falta `npm install`: no tiene dependencias).

- **Doble clic en `iniciar.bat`**, o bien
- desde una terminal:

  ```powershell
  node Visualizador/server.js --open
  ```

Se abre **http://localhost:8765**. Para cerrarlo, pulsa `Ctrl+C` en la ventana del servidor.

Opciones: `node server.js [carpeta_con_pddl] [puerto] [--open]`

| Argumento | Por defecto | Para qué |
|---|---|---|
| `carpeta_con_pddl` | `../Desarrollo` | Carpeta de la que se leen los `.pddl` y los planes (`.plan`, `.sol`, `.txt`) |
| `puerto` | `8765` | Úsalo si ese puerto ya está ocupado |
| `--open` | — | Abre el navegador al arrancar |

Con servidor tienes **recarga en vivo**: guardas el `.pddl` en VS Code y el visualizador se actualiza solo. Si además marcas **«Replanificar al guardar»**, vuelve a pedir el plan.

## 2. Sin servidor (para compartir con compañeros)

Basta con copiar la carpeta `Visualizador/public` y abrir **`public/index.html`** con doble clic (mejor en Chrome o Edge). Después:

- **Abrir archivos…**, o arrastra a la ventana el dominio y el problema (`.pddl`); también vale un plan (`.plan` o `.txt`).
- **Vincular carpeta…** (solo Chrome y Edge): elige la carpeta con tus `.pddl` y se recarga sola cada vez que guardas.
- **Resolver** funciona igual: el navegador llama directamente a `solver.planning.domains`.

Los archivos cargados, los planes y la colocación del mapa se recuerdan en el navegador (`localStorage`).

## 3. Recorrido por la pantalla

| Zona | Qué muestra |
|---|---|
| **Cabecera** | Problema y dominio (el dominio se empareja solo por `(:domain …)`), planificador (`lama-first` o `dual-bfws-ffparser`), **Resolver**, **Pegar plan** (por ejemplo, la salida del planificador en VS Code) y los planes guardados en la carpeta. |
| **Línea de tiempo** | `⏮ ◀ ▶ ▶▏ ⏭`, barra deslizante y velocidad. Debajo, un resumen: planificador, pasos, coste, nodos expandidos y si el plan es válido, en qué paso falla o si no cumple las metas. |
| **Plan** (izquierda) | La lista de acciones. Haz clic en un paso para saltar a él. El log completo del planificador está en la pestaña *Salida del planificador*. |
| **Mapa** | Ver la leyenda más abajo. **Rueda del ratón** (o `+` `−`) para acercar o alejar y **arrastrar el fondo** para moverte; «Encuadrar» o doble clic en el fondo vuelven a la vista completa. Puedes arrastrar los nodos; «Recolocar» los vuelve a colocar automáticamente. Al hacer clic en un objeto, la pestaña *Estado* se filtra por él. |
| **Agentes y Metas** (derecha) | Cada rover: posición, batería, equipo, almacenes, cámaras y datos. Cada lander: canal libre y `lander_site`. Las metas indican en qué paso se logran. |
| **Pestañas** (abajo) | *Acción del paso*, *Estado*, *Hacia delante*, *Hacia atrás*, *Diagnóstico* y *Salida del planificador*. |
| **Código** (abajo) | El dominio y el problema con lo que importa en el paso actual resaltado. |

**Teclado:** `←` `→` paso a paso · `Inicio` `Fin` · `Espacio` para reproducir o pausar.

### Leyenda del mapa

- **Waypoint**: círculo. **S** indica una muestra de suelo y **R** una de roca; si desaparecen en este paso, queda un «fantasma».
- **`can_traverse`**: línea del color del rover, con flecha si solo se puede ir en un sentido.
- **`visible`**: línea discontinua gris.
- **`visible_from`**: línea punteada morada que une un objetivo (estrella) con un waypoint.
- **Lander**: aparece sobre su waypoint; el punto indica si el canal está libre. Un aro dorado marca `lander_site` (parte 4).
- **Rover**: la barra es la batería, el cuadrado el almacén (vacío o lleno) y el punto la cámara calibrada.
- **Etiquetas** como «suelo ✓» o «suelo ?»: indican que el dato ya se ha comunicado o que la meta sigue pendiente.
- **Efecto del paso**: estela al moverse, señal al comunicar, haz al calibrar o fotografiar, pulso al tomar una muestra, ⚡ al recargar, ⇣ al vaciar el almacén y ✗ si la acción falla.

### Colores en el código

- verde: precondición que se cumple;
- rojo: precondición que falla;
- **+**: hecho que se añade;
- **−**: hecho que se borra;
- tachado: hecho de `:init` que ya no es verdad;
- ✓ / ○: meta conseguida o pendiente.

En el margen, ⛔ marca un error de sintaxis.

## 4. Herramientas extra

- **Hacia delante** (encadenamiento hacia delante): lista todas las acciones aplicables en el estado actual.
  - **Aplicar** activa el *modo manual*: el plan se corta en ese paso y sigue con la acción que elijas. **Restaurar** vuelve al plan original.
  - **¿Por qué no?** explica, para cualquier acción, qué precondiciones fallan en las instancias que más se acercan.
- **Hacia atrás** (encadenamiento hacia atrás): parte de las metas y muestra las acciones relevantes, es decir, las que añaden algún átomo de la meta sin borrar ninguno.
  - **Regresar** calcula la nueva submeta: (meta − añadidos) ∪ precondiciones.
  - Las migas de pan permiten volver a niveles anteriores.
- **Editar borrador**: cambia el dominio o el problema y lo ves al momento.
  - Nunca se guarda en disco: usa «Copiar texto» y pégalo en VS Code si te convence.
- **Diagnóstico**: detecta, entre otras cosas:
  - errores de sintaxis, con la línea probable de un paréntesis que falta o sobra;
  - predicados, objetos o tipos no declarados;
  - aridades incorrectas;
  - requisitos (`:requirements`) que faltan;
  - planes inválidos.

## 5. Qué PDDL entiende

Entiende STRIPS con `:typing`, `:equality`, `:negative-preconditions` y ADL básico (`or`, `imply`, `forall`, `exists`, `when`).

Lo que **no** simula:

- fluentes numéricos (`increase`, `:functions`);
- `:metric`, del que solo avisa;
- acciones durativas.

Es suficiente para el dominio de la actividad, en el que la batería se modela con niveles y el predicado `lower`.

## 6. Problemas frecuentes

| Síntoma | Solución |
|---|---|
| «El puerto 8765 ya está en uso» | Ya hay otro visualizador abierto, o usa otro puerto: `node server.js ../Desarrollo 8766` |
| «Resolver» falla sin conexión | Pega el plan con **Pegar plan**: acepta la salida tal cual del planificador de VS Code. |
| «El problema no tiene solución» | El planificador no encontró ningún plan (el log está en *Salida del planificador*). El plan anterior se conserva con **Restaurar**. *Hacia delante* y *Hacia atrás* ayudan a encontrar qué falta, por ejemplo un `can_traverse`. |
| No aparece «Vincular carpeta…» | Tu navegador no la permite (Firefox, Safari). Usa Chrome o Edge, o el modo con servidor. |

## 7. Estructura

```
Visualizador/
├── iniciar.bat          lanzador para Windows
├── server.js            servidor local (Node, sin dependencias, solo lectura)
└── public/
    ├── index.html
    ├── css/app.css
    └── js/
        ├── pddl.js      lector de PDDL, tipos y diagnósticos
        ├── sim.js       simulación, encadenamiento hacia delante y hacia atrás
        ├── map.js       mapa SVG
        ├── panels.js    paneles (agentes, acción, estado, extras)
        ├── source.js    vista del código con resaltado y borrador
        └── app.js       lógica de la aplicación
```
