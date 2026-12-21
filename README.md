# ticket-analyzer-mcp

Client-neutral MCP server for reading, searching, and analyzing Trello, Jira, and Azure DevOps tickets.

[Español](#español) | [English](#english)

## Español

`ticket-analyzer-mcp` es un servidor MCP que permite a un agente de IA leer, buscar, analizar y comentar tickets de **Trello**, **Jira** y **Azure DevOps**. Funciona con **Claude Code** y **Codex** (registro automático con `install`) y con **Pi** (instalación manual).

### Requisitos

- Node.js 18 o superior y npm.
- Un cliente MCP: Claude Code o Codex en el `PATH` (Pi es manual).
- Git, para que `setup` pueda verificar que `.env` no se versiona.

### Inicio rápido

| # | Comando | Cuándo |
|---|---------|--------|
| 1 | `npm install --global ticket-analyzer-mcp` | una vez por máquina |
| 2 | `ticket-analyzer-mcp install` | una vez por máquina |
| 3 | `ticket-analyzer-mcp setup` | una vez por proyecto, dentro del proyecto |

1. **Instalar el paquete.**
2. **Registrar el servidor** en tus clientes. Imprime los comandos exactos, pide una confirmación y no guarda ninguna credencial.
3. **Guardar las credenciales** del proveedor en el `.env` del proyecto. Pide los valores en prompts enmascarados, muestra un plan sin secretos y pide una confirmación.

Después, **reiniciar el cliente** (Claude Code o Codex) y verificar:

| Comprobación | Comando |
|--------------|---------|
| Configuración local (sin red) | `ticket-analyzer-mcp status` |
| Conexión real con los proveedores | `ticket-analyzer-mcp doctor` |
| Que el cliente ve el servidor | `claude mcp list` / `codex mcp list`, o `/mcp` dentro de Claude Code |

### Credenciales

| Proveedor | Qué pide | Dónde obtenerlo | Permiso mínimo |
|-----------|----------|-----------------|----------------|
| Trello | `TRELLO_API_KEY`, `TRELLO_TOKEN` | <https://trello.com/app-key> | Lectura; escritura solo para comentar |
| Jira | `JIRA_HOST`, `JIRA_EMAIL`, `JIRA_API_TOKEN` | Host como `empresa.atlassian.net` (se acepta con `https://`); token en la configuración de seguridad de tu cuenta Atlassian | Acceso de lectura; escritura solo para comentar |
| Azure DevOps | `AZURE_DEVOPS_ORG`, `AZURE_DEVOPS_PROJECT`, `AZURE_DEVOPS_PAT` | PAT en Azure DevOps, *User settings > Personal access tokens* | `Work Items: Read`; `Work Items: Read & Write` solo para comentar |

En Azure DevOps, organización y proyecto son **nombres**, no URLs (`miorg`, no `https://dev.azure.com/miorg`). Solo se admite `dev.azure.com`. Un solo proveedor es suficiente.

### Qué se puede hacer

El agente usa estas herramientas; basta con pedirlo en lenguaje natural ("analizá el ticket 1646").

| Proveedor | Herramientas |
|-----------|--------------|
| Trello | `get_trello_card` (tarjeta completa), `list_trello_cards` (por tablero o búsqueda), `add_trello_comment` |
| Jira | `get_jira_issue` (por clave, ej. `PROJ-123`), `search_jira_issues` (JQL), `add_jira_comment` |
| Azure DevOps | `get_azure_work_item` (ticket y todos sus hijos), `search_azure_work_items` (WIQL), `add_azure_comment` |
| Cualquiera | `analyze_ticket` (evidencia del ticket, no un plan), `get_status` (qué proveedores están configurados y conectados) |

Las imágenes y los adjuntos de texto son opcionales (`include_images` e `include_text_attachments`, ambos en `false` por defecto). Cada consulta admite hasta 20 archivos y 10 MiB en total. Los comentarios solo se publican si se piden.

### Comandos

| Comando | Qué hace |
|---------|----------|
| `ticket-analyzer-mcp` | Inicia el servidor MCP por stdio (lo ejecuta el cliente) |
| `ticket-analyzer-mcp install` | Registra el servidor una vez por máquina (Claude Code, Codex) |
| `install --clients a,b` | Limita a estos clientes (`claude`, `codex`); por defecto, todos los que estén en el `PATH` |
| `install --dry-run` | Imprime los comandos sin ejecutar nada |
| `ticket-analyzer-mcp setup` | Guarda las credenciales en el `.env` de este proyecto (una vez por proyecto) |
| `setup --providers a,b` | Elige proveedores de antemano (`trello`, `jira`, `azure`) |
| `setup --dry-run` | Muestra el plan sin secretos y no escribe nada; requiere `--providers` |
| `ticket-analyzer-mcp doctor` | Diagnostica Node, `.env`, proveedores y conexión |
| `ticket-analyzer-mcp status` | Revisa la configuración local, sin llamadas de red |
| `ticket-analyzer-mcp --help` | Muestra la ayuda |

`setup` ya no acepta `--clients`, `--local` ni `--configure-clients`: el registro de clientes es de `install`.

### Cómo encuentra las credenciales

- El servidor usa el `.env` de la **raíz del proyecto**, que busca subiendo desde el directorio actual (el ancestro más cercano con `.git`, también en worktrees, o si no con `package.json`). Funciona aunque el cliente se abra en una subcarpeta.
- Las variables de entorno reales tienen precedencia sobre el `.env`.
- `TICKET_ANALYZER_ENV_FILE` permite señalar otro archivo.
- `.env` debe estar ignorado por Git: `setup` lo agrega a `.gitignore`, lo verifica y se niega si el archivo está versionado.

### Problemas frecuentes

| Síntoma | Causa y solución |
|---------|------------------|
| `install`: "a different ticket-analyzer registration exists" | Ya hay un `ticket-analyzer` registrado con otro comando (por ejemplo, de una versión anterior que registraba por proyecto). `install` nunca lo reemplaza. Quitarlo con el comando que imprime (`claude mcp remove ticket-analyzer -s <alcance>` o `codex mcp remove ticket-analyzer`) y volver a ejecutar `install`. |
| Las herramientas responden "credentials not configured" | Falta el `.env` del proyecto o está incompleto. Ejecutar `ticket-analyzer-mcp setup` en la raíz del proyecto, revisar con `status` y reiniciar el cliente. |
| `command not found` o el servidor no arranca tras cambiar de versión de Node | El registro guarda la ruta absoluta del Node que ejecutó `install`. Quitar el registro y volver a ejecutar `install` con el Node actual. |
| El cliente no muestra el servidor | Reiniciar el cliente. Si sigue sin aparecer, `claude mcp list` / `codex mcp list` y volver a ejecutar `install`. |
| `install`: "No supported client ... found on PATH" | Instalar Claude Code o Codex, o usar el plugin de Claude o Pi (ver abajo). |
| `setup` se niega a escribir | `.env` está versionado o no se puede ignorar. Quitarlo del índice (`git rm --cached .env`), rotar las credenciales expuestas y repetir. |

### Otras formas de ejecutarlo

- **Plugin de Claude Code.** Alternativa a `install` para Claude: `claude plugin marketplace add ocampott/ticket-analyzer-mcp` y `claude plugin install ticket-analyzer@ticket-analyzer-mcp`. **No combinar** con `install` para Claude: el servidor quedaría duplicado. Igual hace falta `setup` en cada proyecto.
- **Pi.** Instalación manual, ver [docs/pi-install.md](docs/pi-install.md).
- **Desde el código (desarrollo).** `npm install`, `npm run build`, `npm link`; luego los mismos comandos de arriba. El registro apunta al `dist/index.js` de ese checkout: recompilar y reiniciar el cliente tras cada cambio.

### Actualizar y quitar

- Actualizar: `npm update --global ticket-analyzer-mcp` y reiniciar el cliente. Si cambió la ruta de instalación o de Node, quitar el registro y volver a ejecutar `install`.
- Quitar el registro: `claude mcp remove ticket-analyzer -s user` y/o `codex mcp remove ticket-analyzer`.
- Quitar el paquete: `npm uninstall --global ticket-analyzer-mcp`. Cada proyecto conserva su `.env`; borrarlo a mano si ya no se usa.

Guías detalladas: [flujo de agentes](docs/agent-workflow.md), [Codex](docs/codex-install.md), [Pi](docs/pi-install.md).

## English

`ticket-analyzer-mcp` is an MCP server that lets an AI agent read, search, analyze and comment on **Trello**, **Jira** and **Azure DevOps** tickets. It works with **Claude Code** and **Codex** (registered automatically by `install`) and with **Pi** (manual install).

### Requirements

- Node.js 18 or newer and npm.
- An MCP client: Claude Code or Codex on `PATH` (Pi is manual).
- Git, so `setup` can verify `.env` is not tracked.

### Quick start

| # | Command | When |
|---|---------|------|
| 1 | `npm install --global ticket-analyzer-mcp` | once per machine |
| 2 | `ticket-analyzer-mcp install` | once per machine |
| 3 | `ticket-analyzer-mcp setup` | once per project, inside the project |

1. **Install the package.**
2. **Register the server** with your clients. It prints the exact commands, asks one confirmation and stores no credential.
3. **Store the provider credentials** in the project's `.env`. It asks for the values in masked prompts, shows a secret-free plan and asks one confirmation.

Then **restart the client** (Claude Code or Codex) and verify:

| Check | Command |
|-------|---------|
| Local configuration (no network) | `ticket-analyzer-mcp status` |
| Real connection to the providers | `ticket-analyzer-mcp doctor` |
| The client sees the server | `claude mcp list` / `codex mcp list`, or `/mcp` inside Claude Code |

### Credentials

| Provider | Asks for | Where to get it | Minimum permission |
|----------|----------|-----------------|--------------------|
| Trello | `TRELLO_API_KEY`, `TRELLO_TOKEN` | <https://trello.com/app-key> | Read; write only to comment |
| Jira | `JIRA_HOST`, `JIRA_EMAIL`, `JIRA_API_TOKEN` | Host like `company.atlassian.net` (`https://` is accepted); token in your Atlassian account security settings | Read access; write only to comment |
| Azure DevOps | `AZURE_DEVOPS_ORG`, `AZURE_DEVOPS_PROJECT`, `AZURE_DEVOPS_PAT` | PAT in Azure DevOps, *User settings > Personal access tokens* | `Work Items: Read`; `Work Items: Read & Write` only to comment |

In Azure DevOps, organization and project are **names**, not URLs (`myorg`, not `https://dev.azure.com/myorg`). Only `dev.azure.com` is supported. One provider is enough.

### What you can do

The agent uses these tools; just ask in natural language ("analyze ticket 1646").

| Provider | Tools |
|----------|-------|
| Trello | `get_trello_card` (full card), `list_trello_cards` (by board or search), `add_trello_comment` |
| Jira | `get_jira_issue` (by key, e.g. `PROJ-123`), `search_jira_issues` (JQL), `add_jira_comment` |
| Azure DevOps | `get_azure_work_item` (the ticket and all its children), `search_azure_work_items` (WIQL), `add_azure_comment` |
| Any | `analyze_ticket` (ticket evidence, not a plan), `get_status` (which providers are configured and connected) |

Images and text attachments are opt-in (`include_images` and `include_text_attachments`, both `false` by default). Each request allows up to 20 files and 10 MiB total. Comments are only posted when requested.

### Commands

| Command | What it does |
|---------|--------------|
| `ticket-analyzer-mcp` | Starts the MCP server over stdio (run by the client) |
| `ticket-analyzer-mcp install` | Registers the server once per machine (Claude Code, Codex) |
| `install --clients a,b` | Limit to these clients (`claude`, `codex`); default: every one on `PATH` |
| `install --dry-run` | Prints the commands without running anything |
| `ticket-analyzer-mcp setup` | Stores credentials in this project's `.env` (once per project) |
| `setup --providers a,b` | Select providers up front (`trello`, `jira`, `azure`) |
| `setup --dry-run` | Shows the secret-free plan and writes nothing; needs `--providers` |
| `ticket-analyzer-mcp doctor` | Diagnoses Node, `.env`, providers and connection |
| `ticket-analyzer-mcp status` | Checks local configuration, no network calls |
| `ticket-analyzer-mcp --help` | Shows help |

`setup` no longer accepts `--clients`, `--local` or `--configure-clients`: client registration belongs to `install`.

### How it finds credentials

- The server uses the `.env` at the **project root**, found by walking up from the current directory (the nearest ancestor with `.git`, including worktrees, otherwise `package.json`). It works even when the client is opened in a subfolder.
- Real environment variables win over the `.env`.
- `TICKET_ANALYZER_ENV_FILE` can point to another file.
- `.env` must stay git-ignored: `setup` adds it to `.gitignore`, verifies it, and refuses if the file is tracked.

### Troubleshooting

| Symptom | Cause and fix |
|---------|---------------|
| `install`: "a different ticket-analyzer registration exists" | A `ticket-analyzer` is already registered with another command (for example from an earlier version that registered per project). `install` never overwrites it. Remove it with the command it prints (`claude mcp remove ticket-analyzer -s <scope>` or `codex mcp remove ticket-analyzer`), then rerun `install`. |
| Tools answer "credentials not configured" | The project `.env` is missing or incomplete. Run `ticket-analyzer-mcp setup` at the project root, check with `status`, restart the client. |
| `command not found` or the server fails to start after switching Node versions | The registration stores the absolute path of the Node that ran `install`. Remove the registration and rerun `install` with the current Node. |
| The client does not show the server | Restart the client. If it still does not appear, check `claude mcp list` / `codex mcp list` and rerun `install`. |
| `install`: "No supported client ... found on PATH" | Install Claude Code or Codex, or use the Claude plugin or Pi (below). |
| `setup` refuses to write | `.env` is tracked or cannot be ignored. Untrack it (`git rm --cached .env`), rotate exposed credentials and retry. |

### Other ways to run it

- **Claude Code plugin.** Alternative to `install` for Claude: `claude plugin marketplace add ocampott/ticket-analyzer-mcp` and `claude plugin install ticket-analyzer@ticket-analyzer-mcp`. **Never combine** it with `install` for Claude, or the server is duplicated. `setup` is still needed in each project.
- **Pi.** Manual install, see [docs/pi-install.md](docs/pi-install.md).
- **From a checkout (development).** `npm install`, `npm run build`, `npm link`; then the same commands as above. The registration points to that checkout's `dist/index.js`: rebuild and restart the client after each change.

### Updating and removing

- Update: `npm update --global ticket-analyzer-mcp`, then restart the client. If the install path or Node changed, remove the registration and rerun `install`.
- Remove the registration: `claude mcp remove ticket-analyzer -s user` and/or `codex mcp remove ticket-analyzer`.
- Remove the package: `npm uninstall --global ticket-analyzer-mcp`. Each project keeps its `.env`; delete it by hand if no longer needed.

Detailed guides: [agent workflow](docs/agent-workflow.md), [Codex](docs/codex-install.md), [Pi](docs/pi-install.md).
