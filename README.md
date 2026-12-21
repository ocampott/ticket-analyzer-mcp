# ticket-analyzer-mcp

Client-neutral MCP server for reading, searching, and analyzing Trello, Jira, and Azure DevOps tickets.

[Español](#español) | [English](#english)

## Español

### Dos pasos: `install` una vez por máquina, `setup` una vez por proyecto

1. **`ticket-analyzer-mcp install`** registra el servidor una sola vez en tu usuario (Claude Code y/o Codex), sin ninguna ruta de proyecto ni credencial. Después funciona en cualquier proyecto.
2. **`ticket-analyzer-mcp setup`** guarda las credenciales del proveedor en el `.env` ignorado de cada proyecto. No registra ningún cliente.

El servidor busca el `.env` subiendo desde el directorio actual hasta la raíz del proyecto (el ancestro más cercano con `.git`, también en worktrees, o si no con `package.json`), así que funciona aunque el agente se inicie en una subcarpeta. `TICKET_ANALYZER_ENV_FILE` sigue permitiendo señalar otro archivo.

El plugin de Claude Code (instalación desde el marketplace o `claude --plugin-dir <checkout>`) ya incluye el servidor: para Claude, `install` y el plugin son alternativas, no se combinan. Si se usa el plugin, solo hace falta `setup` en cada proyecto.

### Desde el código local

Requisitos: Git, Node.js, npm y, para registrar clientes, Claude Code o Codex en el `PATH`. La versión 3.0.0 todavía no está publicada en npm (la última publicada es la 2.3.1, que no tiene este flujo): por ahora se usa el checkout.

```bash
cd /path/to/pm-mcp
PM_MCP="$(pwd -P)"
npm ci --ignore-scripts
npm run build
node "$PM_MCP/bin/pm-mcp.js" install            # una vez por máquina

cd /path/to/consumer-project
node "$PM_MCP/bin/pm-mcp.js" setup --providers trello   # una vez por proyecto
node "$PM_MCP/bin/pm-mcp.js" status
claude
```

Un solo proveedor es suficiente: sustituir `trello` por `jira` o `azure` si corresponde. Introducir las credenciales solo en las preguntas enmascaradas; Enter conserva un valor guardado. El registro apunta al Node que ejecutó `install` y a `dist/index.js` del checkout: después de cambios, volver a compilar y reiniciar el cliente; si cambia la versión de Node o la ubicación del checkout, quitar el registro con el comando que `install` imprime y volver a ejecutarlo. No publicar `.env`.

### Instalación central (solo para versiones publicadas)

Cuando haya una versión publicada con este flujo, se instala una sola vez para toda la máquina:

```bash
npm install --global ticket-analyzer-mcp@3.0.0
ticket-analyzer-mcp install
```

Desde cada proyecto que debe conservar credenciales:

```bash
ticket-analyzer-mcp setup
ticket-analyzer-mcp status
ticket-analyzer-mcp doctor
ticket-analyzer-mcp
```

Para actualizar la versión central:

```bash
npm update --global ticket-analyzer-mcp
```

Para fijar otra versión central, reinstalarla con una versión exacta, por ejemplo `npm install --global ticket-analyzer-mcp@3.0.0`, y volver a ejecutar `install` si la ruta cambió.

- Sin `--global`: versión aislada por proyecto.
- Con `--global`: una versión central para toda la máquina.

### Cómo funciona `install`

```bash
ticket-analyzer-mcp install
ticket-analyzer-mcp install --clients claude,codex --dry-run
```

Usa la propia CLI de cada cliente: `claude mcp add --scope user ticket-analyzer -- <node> <dist/index.js>` y `codex mcp add ticket-analyzer -- <node> <dist/index.js>`. Sin `--clients` se toma cada cliente que esté en el `PATH`; el que falta se informa y se omite. Pi se instala a mano (ver [Pi](docs/pi-install.md)).

Antes de agregar, consulta si `ticket-analyzer` ya existe. Si es el mismo comando, informa "already registered" y no cambia nada. Si es distinto, se niega, no cambia nada e imprime el comando de eliminación del cliente: nunca reemplaza ni elimina un registro. Imprime los comandos exactos y pide **una sola confirmación**; sin TTY se niega. `--dry-run` imprime el plan sin consultar, preguntar ni ejecutar procesos. Los comandos se ejecutan con un entorno limitado, sin credenciales y sin `--env`. En Windows, `shell: false` no puede usar shims `.cmd` ni `.bat`.

### Cómo funciona `setup`

`setup` solo trata credenciales. Pregunta los proveedores y sus valores (enmascarados), muestra un plan completo sin secretos y pide **una sola confirmación para todo el plan**. Antes de guardar, protege `.env` y su archivo temporal en `.gitignore`; en Git verifica que no estén versionados y que las reglas sean efectivas, y se niega si `.env` está versionado. Conserva las claves ajenas del `.env`. Al terminar indica ejecutar `install` una vez por máquina (o usar el plugin).

Las imágenes y los adjuntos de texto son opcionales (`include_images` e `include_text_attachments`, ambos en `false` por defecto). Cada consulta admite hasta 20 archivos y 10 MiB en total, incluidos los elementos secundarios de Azure. Jira devuelve los comentarios más recientes y avisa cuando faltan páginas. El filtrado de texto oculta credenciales conocidas y patrones comunes, pero no inspecciona el contenido visual de las imágenes.

```bash
ticket-analyzer-mcp setup
ticket-analyzer-mcp setup --dry-run --providers trello,jira
```

`--dry-run` muestra el mismo plan y no escribe nada ni ejecuta ningún proceso hijo; solo requiere `--providers` (`trello`, `jira`, `azure`, separados por coma, que también sirve para saltear esa pregunta en una corrida normal). Las opciones `--clients`, `--local` y `--configure-clients` ya no existen: el registro de clientes se movió a `install`. Si una etapa falla, el comando corta ahí y **no revierte nada automáticamente**: el reporte dice qué se aplicó y qué no.

### Configuración manual

Si un cliente no está en el `PATH`, `install` lo informa y lo omite; la guía detallada de cada uno está en [Claude Code y flujo de agentes](docs/agent-workflow.md), [Codex](docs/codex-install.md) y [Pi](docs/pi-install.md). `install` nunca reemplaza un registro existente.

### Credenciales y flujo seguro

Guardá las credenciales en `.env` (ver [`.env.example`](.env.example)): Trello usa `TRELLO_API_KEY` y `TRELLO_TOKEN`; Jira, `JIRA_HOST`, `JIRA_EMAIL` y `JIRA_API_TOKEN`; Azure DevOps, `AZURE_DEVOPS_ORG`, `AZURE_DEVOPS_PROJECT` y `AZURE_DEVOPS_PAT`. Las variables de entorno reales tienen precedencia. Nunca pongas secretos en la configuración del cliente, el historial o el transcript.

Flujo recomendado: **analizá** el ticket y la evidencia → **pedí un plan** → **confirmá explícitamente** antes de implementar o comentar.

## English

### Two steps: `install` once per machine, `setup` once per project

1. **`ticket-analyzer-mcp install`** registers the server once for your user (Claude Code and/or Codex), with no project path and no credential. It then works in any project.
2. **`ticket-analyzer-mcp setup`** stores the provider credentials in each project's ignored `.env`. It registers no client.

The server finds the `.env` by walking up from the current directory to the project root (the nearest ancestor with `.git`, including in worktrees, otherwise with `package.json`), so it works even when the agent starts in a subfolder. `TICKET_ANALYZER_ENV_FILE` can still point to another file.

The Claude Code plugin (marketplace install or `claude --plugin-dir <checkout>`) already provides the server: for Claude, `install` and the plugin are alternatives, not a combination. With the plugin, only `setup` is needed in each project.

### From a local checkout

Requirements: Git, Node.js, npm and, to register clients, Claude Code or Codex on `PATH`. Version 3.0.0 is not published on npm yet (the latest published version is 2.3.1, which predates this flow), so use the checkout for now.

```bash
cd /path/to/pm-mcp
PM_MCP="$(pwd -P)"
npm ci --ignore-scripts
npm run build
node "$PM_MCP/bin/pm-mcp.js" install            # once per machine

cd /path/to/consumer-project
node "$PM_MCP/bin/pm-mcp.js" setup --providers trello   # once per project
node "$PM_MCP/bin/pm-mcp.js" status
claude
```

One provider is enough: replace `trello` with `jira` or `azure` if appropriate. Enter credentials only in the masked prompts; Enter keeps a stored value. The registration binds the Node executable that ran `install` and the checkout's `dist/index.js`: rebuild and restart the client after code changes; if the Node version or the checkout location changes, remove the registration with the command `install` prints and run it again. Keep `.env` out of Git. For an isolated POSIX smoke test with the real Claude binary and synthetic credentials, run `python3 scripts/test-claude-setup.py` from a built checkout.

### Central installation (published versions only)

Once a version with this flow is published, install it once for the whole machine:

```bash
npm install --global ticket-analyzer-mcp@3.0.0
ticket-analyzer-mcp install
```

Then, from each project that owns credentials:

```bash
ticket-analyzer-mcp setup
ticket-analyzer-mcp status
ticket-analyzer-mcp doctor
ticket-analyzer-mcp
```

Update the central version with:

```bash
npm update --global ticket-analyzer-mcp
```

For a central version pin, install the exact version again, such as `npm install --global ticket-analyzer-mcp@3.0.0`, and rerun `install` if the path changed. The project-local alternative is `npm install ticket-analyzer-mcp@3.0.0`; it affects only that project.

- Without --global: version isolated per project.
- With --global: one central version for the whole machine.

### How `install` works

```bash
ticket-analyzer-mcp install
ticket-analyzer-mcp install --clients claude,codex --dry-run
```

It uses each client's own CLI: `claude mcp add --scope user ticket-analyzer -- <node> <dist/index.js>` and `codex mcp add ticket-analyzer -- <node> <dist/index.js>`. Without `--clients` it takes every client found on `PATH`; a missing one is reported and skipped. Pi stays manual (see [Pi](docs/pi-install.md)).

Before adding, it checks whether `ticket-analyzer` already exists. The same command is reported as "already registered" and nothing changes. A different one is refused: nothing changes and the client's own removal command is printed, so install never replaces or removes a registration. It prints the exact commands and asks for **one confirmation**; without a TTY it refuses. `--dry-run` prints the plan without probing, prompting or spawning anything. Commands run with a limited environment, no credentials and no `--env`. On Windows, `shell: false` cannot use `.cmd` or `.bat` shims.

### How `setup` works

`setup` handles credentials only. It asks for the providers and their values (masked), prints a complete, secret-free plan and asks for **one confirmation covering the whole plan**. Before storing, it protects `.env` and its temporary file in `.gitignore`; in Git it verifies both are untracked and effectively ignored, and refuses when `.env` is tracked. Unrelated `.env` keys are preserved. When done it points to `install` once per machine (or the plugin).

Images and text attachments are opt-in (`include_images` and `include_text_attachments` both default to `false`). Each request allows up to 20 files and 10 MiB total, including Azure child items. Jira returns the newest comments and flags incomplete results. Text redaction covers configured credentials and common secret patterns; it does not inspect the visual contents of images.

```bash
ticket-analyzer-mcp setup
ticket-analyzer-mcp setup --dry-run --providers trello,jira
```

`--dry-run` prints the same plan and writes nothing, spawning no child process; it only needs `--providers` (`trello`, `jira`, `azure`, comma-separated, which can also skip that prompt in a normal run). `--clients`, `--local` and `--configure-clients` no longer exist: client registration moved to `install`. If a stage fails, the command stops there and **rolls nothing back automatically**; the report names what was applied and what was not. Keep provider credentials in the project `.env`; `TICKET_ANALYZER_ENV_FILE` may point to another file and real environment variables take precedence.

### Manual recovery

If a client is not on `PATH`, `install` reports it and skips it; the detailed guide for each is in [Claude Code and agent workflow](docs/agent-workflow.md), [Codex](docs/codex-install.md) and [Pi](docs/pi-install.md). `install` never replaces an existing registration.
