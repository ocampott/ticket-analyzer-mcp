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
| `ticket-analyzer-mcp update` | Actualiza a la última versión: desinstala, reinstala desde npm y registra el servidor de nuevo; no toca las credenciales de los proyectos |
| `ticket-analyzer-mcp setup` | Guarda las credenciales en el `.env` de este proyecto (una vez por proyecto) |
| `setup --providers a,b` | Elige proveedores de antemano (`trello`, `jira`, `azure`) |
| `setup --dry-run` | Muestra el plan sin secretos y no escribe nada; requiere `--providers` |
| `ticket-analyzer-mcp doctor` | Diagnostica Node, `.env`, proveedores y conexión |
| `ticket-analyzer-mcp status` | Revisa la configuración local, sin llamadas de red |
| `ticket-analyzer-mcp --help` | Muestra la ayuda |

`setup` ya no acepta `--clients`, `--local` ni `--configure-clients`: el registro de clientes es de `install`.

### Novedades

- **3.5.0**: el ticket llega con sus vínculos y fechas, y el análisis detecta contradicciones. En Azure DevOps se incluyen las dependencias (predecesor y sucesor), los duplicados, y los pull requests, ramas y commits vinculados; en Jira, los vínculos entre issues, como «is blocked by». En ambos se agregan las fechas de creación, modificación, vencimiento y cierre, sin pedidos adicionales. Con esos datos el análisis informa hechos que antes había que buscar a mano: un ticket cerrado con hijos abiertos, hijos abiertos sin asignar, un ticket bloqueado por otro que no está cerrado, un duplicado, un vencimiento pasado o una pregunta sin responder en el último comentario. Los más graves aparecen también como bloqueantes.
- **3.4.0**: lecturas más rápidas y análisis más confiable. En Azure DevOps ya no se piden los comentarios de los work items que no tienen ninguno y los pedidos van más en paralelo: en una prueba con un servidor simulado, leer un árbol de 40 items fue entre dos y tres veces más rápido. El análisis de un ticket reutiliza la lectura hecha en los últimos dos minutos en lugar de descargarlo otra vez, devuelve un solo informe en vez de repetirlo en varios formatos y avisa cuando la lectura estaba incompleta. El análisis deja de marcar como faltantes los criterios de aceptación cuando el campo de Azure está completo, y reconoce palabras enteras (antes «latest» contaba como «test»). Además, el servidor indica a los clientes qué herramientas solo leen, para que puedan aprobarlas sin preguntar.
- **3.3.1**: el paquete se publica con licencia MIT. Se puede usar, modificar y redistribuir libremente, también en proyectos comerciales, manteniendo el aviso de autoría. Antes no declaraba ninguna licencia, lo que en la práctica impedía adoptarlo en muchas empresas.
- **3.3.0**: la instalación es mucho más rápida y liviana. Antes npm bajaba 128 paquetes y el servidor ocupaba 29 MB; ahora todo viene incluido en tres archivos, npm baja un solo paquete y ocupa cerca de 1,2 MB. Instalar y actualizar tarda segundos. No cambia ningún comando ni hace falta volver a configurar nada.
- **3.2.0**: nuevo comando `ticket-analyzer-mcp update`, para pasar a la última versión sin hacerlo a mano. Antes había que desinstalar el paquete, instalarlo de nuevo y volver a registrar el servidor en cada cliente. Ahora un solo comando muestra lo que va a hacer, pide una confirmación y hace los tres pasos. Las credenciales guardadas en los proyectos no se tocan.
- **3.1.0**: la instalación se divide en dos comandos. `install` registra el servidor en Claude Code y Codex una sola vez por máquina, y `setup` guarda las credenciales de cada proyecto. Antes el servidor se registraba proyecto por proyecto. Además, el servidor encuentra el `.env` aunque el cliente se abra desde una subcarpeta del proyecto.

Historial completo en [CHANGELOG.md](CHANGELOG.md).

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
| `ticket-analyzer-mcp update` | Updates to the latest version: uninstalls, reinstalls from npm and registers the server again; project credentials are left alone |
| `ticket-analyzer-mcp setup` | Stores credentials in this project's `.env` (once per project) |
| `setup --providers a,b` | Select providers up front (`trello`, `jira`, `azure`) |
| `setup --dry-run` | Shows the secret-free plan and writes nothing; needs `--providers` |
| `ticket-analyzer-mcp doctor` | Diagnoses Node, `.env`, providers and connection |
| `ticket-analyzer-mcp status` | Checks local configuration, no network calls |
| `ticket-analyzer-mcp --help` | Shows help |

`setup` no longer accepts `--clients`, `--local` or `--configure-clients`: client registration belongs to `install`.

### What's new

- **3.5.0**: tickets come with their links and dates, and the analysis spots contradictions. Azure DevOps reads now include dependencies (predecessor and successor), duplicates, and linked pull requests, branches and commits; Jira reads include issue links such as "is blocked by". Both add the created, updated, due and closed dates, with no extra requests. With that data the analysis reports facts that used to be checked by hand: a closed ticket with open children, open children with no assignee, a ticket blocked by another that is not closed, a duplicate, a past due date, or an unanswered question in the latest comment. The serious ones are also listed as blocking issues.
- **3.4.0**: faster reads and a more reliable analysis. On Azure DevOps, comments are no longer requested for work items that have none and the remaining requests run more in parallel: in a test against a simulated server, reading a 40-item tree was two to three times faster. Analyzing a ticket reuses a read of it made in the last two minutes instead of downloading it again, returns one report instead of repeating it in several formats, and says when the read was incomplete. The analysis no longer reports acceptance criteria as missing when the Azure field is filled, and it matches whole words ("latest" used to count as "test"). The server also tells clients which tools only read, so they can approve them without asking.
- **3.3.1**: the package is released under the MIT license. It can be used, modified and redistributed freely, including in commercial projects, as long as the copyright notice is kept. Before, it declared no license, which in practice kept many companies from adopting it.
- **3.3.0**: installation is much faster and lighter. Before, npm downloaded 128 packages and the server took 29 MB; now everything ships inside three files, npm downloads a single package and it takes about 1.2 MB. Installing and updating takes seconds. No command changes and nothing needs to be configured again.
- **3.2.0**: new `ticket-analyzer-mcp update` command, to move to the latest version without doing it by hand. Before, you had to uninstall the package, install it again and register the server with each client again. Now one command shows what it will do, asks one confirmation and does all three steps. Credentials stored in your projects are left alone.
- **3.1.0**: installation is split into two commands. `install` registers the server with Claude Code and Codex once per machine, and `setup` stores the credentials of each project. Before, the server was registered project by project. The server also finds `.env` when the client is opened from a subfolder of the project.

Full history in [CHANGELOG.md](CHANGELOG.md).
