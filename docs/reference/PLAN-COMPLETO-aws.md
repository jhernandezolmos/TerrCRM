# Plan completo: CRM agéntico propio en AWS (eu-central-1)

**Para:** Juan Hernández Olmos · **Autor:** Grok Bot · **Fecha:** sábado 5 dic 2026 (hora de Berlín, CET)
**Estado:** plan para decidir. **No se ha creado ni tocado nada en AWS y no se ha contactado al agente @aws.** Los datos de la cuenta son los que **reportó @aws (solo lectura, 5 dic 19:58 CET)**; no los he verificado yo.

Documento autocontenido: se puede leer de principio a fin sin abrir otros. Para el agente que programe están los detalles normativos en inglés: `HANDOVER-aws.md` + `PROMPT-aws.md` (AWS), `HANDOVER.md` (diseño de dominio), `research/REVERSE-ENGINEERING.md` (ingeniería inversa con Evidence IDs) y `research/SOURCES.md` (fuentes).

Convenciones: precios en **USD, lista, eu-central-1, 730 h/mes**, leídos el 5 dic 2026 (AWS Price List, docs de AWS y Mistral). Las cuentas son mías y están marcadas como «cálculo». Lo que no pude verificar dice **NO VERIFICADO** y no lleva cifra inventada.

---------------------------------------------------------------------

## 0. Resumen en 12 líneas

1. **Producto:** un CRM propio, agent-native, multi-tenant, con tus datos en tu cuenta de AWS en Frankfurt; agentes que **proponen** y humanos que **aprueban**; servidor **MCP remoto** para Claude y Copilot desde el MVP.
2. **Por qué propio y no Twenty:** en Twenty la seguridad por fila, compartir registros y grupos de acceso son **licencia Enterprise comercial** y van en el ORM, no en Postgres (ver §2). Nosotros lo hacemos con **RLS forzado en Postgres**, sin dependencia de licencias.
3. **Host recomendado:** **EC2 `t4g.small`** (Graviton, 2 GiB) con Docker Compose (Caddy + api + worker + agentes + Postgres 18/pgvector) en la **default VPC, subred de eu-central-1c** (la misma AZ que la GPU). **Alternativa: Lightsail 2 GB.**
4. **⚠️ Coste: el volumen EBS de 130 GB de la GPU (≈ $12.4/mes aunque esté parada) rompe el límite de $30.** EC2 + GPU tal cual = **≈ $33.4/mes sin tokens ni horas GPU**. Hay que elegir: reducir/snapshot del volumen GPU, Lightsail, o subir el presupuesto (§10).
5. **Modelos:** **Bedrock hoy no se puede usar** (verificación de cuenta incompleta: Claude da AccessDenied, Nova Lite tiene cuota diaria 0). Día 1: **Mock + Ollama** (desarrollo), **Mistral EU** (con tu OK y DPA) para lo interactivo, **Qwen en la GPU** para batch (con tu aprobación). Tras la verificación: **Nova Lite/Micro** (elegibles para créditos) y Qwen3 32B en Bedrock.
6. **Acción tuya clave:** abrir el **caso de soporte de verificación de Bedrock** (§9.4) y revisar *Applicable products* de los créditos.
7. **Presupuestos:** los 3 budgets actuales son **de toda la cuenta**: el CRM cuenta para ellos y podría disparar la parada de la GPU. Propuesta de re-scope con etiquetas (§8.6), con tu aprobación.
8. **Créditos:** ≈ **$152** restantes. Duran **≈ 4.3 a 7.2 meses** según el escenario (§10.3).
9. **Dominio:** subdominio de **padel24seven.de** vía DNS externo (p. ej. `crm.padel24seven.de`) o dominio nuevo; sin Route 53.
10. **Stack recomendado:** Node/TypeScript (Rust se mantiene como alternativa; misma factura AWS).
11. **IaC y despliegue:** AWS CDK (TypeScript), GitHub Actions con OIDC (sin claves), despliegue por SSM Run Command (sin SSH).
12. **Hitos:** J0 (acciones tuyas) → A0 → A → A.5 (primer gasto AWS) → B → C → D → E = MVP (§11).

---------------------------------------------------------------------

## 1. Visión y alcance

**Visión.** Un CRM pequeño y sólido para tu empresa, donde:
- los datos viven en **tu cuenta de AWS en la UE** (Frankfurt);
- los **agentes** (investigación de cuentas, borradores, higiene de datos) trabajan dentro de las mismas reglas que un usuario y **nunca escriben sin pasar por la capa de comandos**; las escrituras de riesgo crean **propuestas** que aprueba un humano en la web;
- **Claude y Copilot** pueden leer y proponer cambios vía **MCP** con OAuth, con los mismos permisos que el usuario que conecta.

**Alcance del MVP:** cuentas, contactos, pipelines/etapas, oportunidades, actividades, tareas; campos y objetos personalizados; importación CSV; aprobaciones; auditoría encadenada por hash; webhooks firmados; MCP remoto con OAuth; dos agentes; GDPR (exportar/borrar); presupuestos de tokens; backups y restauración probada.

**Fuera del MVP:** correo/calendario sincronizado, leads como objeto propio, búsqueda avanzada (Meilisearch/OpenSearch), alta disponibilidad, multi-AZ, WAF/ALB, RDS/Aurora, más agentes.

**Restricciones:** ≤ $30/mes de AWS (ver §10: hoy no cabe sin decisiones), región eu-central-1, solo licencias permisivas en el producto, nada secreto en git, la GPU de Qwen sin endpoint público.

---------------------------------------------------------------------

## 2. Qué tomamos de cada sistema (según la ingeniería inversa)

Método: Twenty (código fuente completo) con herramientas de repo; paquetes npm oficiales publicados (HubSpot, Salesforce) y uno comunitario (Attio) con análisis estático REA; servidores alojados (HubSpot remoto, Salesforce Hosted MCP, Attio, Zoho) con documentación pública. **Solo patrones, nada de código.** Detalle, hechos/inferencias/incógnitas y Evidence IDs en `research/REVERSE-ENGINEERING.md`.

| Sistema | Qué observamos | Qué adoptamos |
|---|---|---|
| **HubSpot** (paquete `@hubspot/mcp-server` 0.4.0, REA `ev_29ab07ee…`; MCP remoto, docs) | Local: 21 herramientas, **ninguna de borrado**, lotes de máx. 100, token de *private app*, aviso de escritura **solo en el texto del prompt**. Remoto (GA abril 2026): **OAuth 2.1 + PKCE**, actúa como el usuario, scopes derivados de las herramientas, `discover_hubspot_schema` devuelve **lectura/escritura por objeto**, escrituras con **resumen de cambios + confirmación explícita**; con «Sensitive Data» bloquea actividades en MCP. | Sin herramientas de borrado en MCP; descubrimiento de esquema con permisos del llamante; confirmación **en el servidor**, nunca solo en el prompt; clase de datos «restringido» nunca expuesta por MCP; los PAT solo para scripts, no para conectores. |
| **Salesforce** (`@salesforce/mcp` 0.30.15 `ev_0baa97e6…`, dx-core 0.10.0 `ev_448342fb…`; Hosted MCP, docs) | Local: lista blanca obligatoria de orgs (`--orgs`), toolsets, estado **GA/NON_GA** por herramienta, herramientas dinámicas; **limitador token-bucket 60/min, ráfaga 10** alrededor de cada herramienta; telemetría activada por defecto. Alojado: servidores **separados por capacidad** (lecturas / mutaciones / borrados), `getObjectSchema` con **modo índice y modo detalle + guía escrita por el admin**, **solo authorization code + PKCE**, servidores **desactivados por defecto**, respeta CRUD/FLS/sharing y atribuye al usuario en la auditoría. | Perfiles de herramientas por token (`read` por defecto, `write-propose`); `release_state` por herramienta; MCP **desactivado por tenant por defecto**; rate limit 60/min ráfaga 10; `describe_schema` con índice/detalle y campo `ai_guidance` por objeto/campo; sin telemetría a terceros. |
| **Attio** (paquete comunitario `attio-mcp` 2.0.1 `ev_a1654888…`; MCP oficial, docs) | Comunitario: modo `search` con lista blanca de 3 herramientas que **falla cerrado**; anotaciones MCP **derivadas de una única ficha de "operación"**; reintentos con backoff en 408/429/5xx. Oficial: OAuth como el usuario, sin API keys; **lecturas autoaprobadas, escrituras piden confirmación**; incluye *merge*. | Anotaciones generadas desde el registro de comandos (fuente única); lecturas sin fricción, escrituras con propuesta; *merge* fuera de MCP en el MVP. |
| **Zoho CRM** (docs) | 4 servidores alojados: **Data Insights (solo lectura)**, Data Operations (CRUD), personalización de módulos, workflows; todo limitado al rol del usuario. | Confirma la separación lectura/escritura/admin. |
| **Twenty** (código fuente, commit `e7096a88e6c2`) | Modelo **dirigido por metadatos** (25 tipos de campo; flags `isCustom`, `isAuditLogged`, `isSearchable`); **un schema de Postgres por workspace, sin RLS de Postgres**; roles asignables a **usuarios, agentes, API keys y aplicaciones**; soft-delete separado de destruir; permisos por campo. **RLS por fila, compartir registros, grupos de acceso, registros privados y reglas de validación = licencia Enterprise.** Agentes: herramienta `propose_tool_call` con **resumen para quien decide**, aprobar/rechazar con feedback, **solo se pueden editar los campos propuestos** porque se guardan como **snapshot para detectar conflictos**; resultados `executed/rejected/failed/conflict`; una tarjeta = un registro. MCP: `WWW-Authenticate` con `resource_metadata`, spec **2026-07-28**, modos de herramientas, y **excluye de MCP** intérprete de código, peticiones HTTP y lectura de ficheros. Webhooks: **HMAC-SHA256 con timestamp y nonce**. Auditoría: log de eventos analítico (sin cadena de hash). | Metadatos para campos/objetos personalizados (ya en el diseño); roles para agentes; soft-delete ≠ borrar; **snapshot + conflicto en propuestas (nuevo)**; una propuesta por registro; excluir herramientas de "mundo abierto" de MCP; webhooks con timestamp + nonce; **mantener nuestra auditoría con cadena de hash** y RLS en Postgres (lo que Twenty cobra). |

**Qué cambió en el diseño gracias a la ingeniería inversa:** (1) propuestas con **snapshot de campos y resultado `conflict`**; (2) **perfiles de herramientas MCP** y MCP **apagado por defecto** por tenant; (3) `describe_schema` con **índice/detalle, permisos del llamante y `ai_guidance`**; (4) **anotaciones generadas** desde el registro de comandos; (5) **sin borrado ni merge por MCP**; (6) **excluir herramientas de mundo abierto**; (7) rate limit **token bucket 60/min, ráfaga 10**. **Qué se confirmó:** OAuth 2.1 + PKCE actuando como el usuario, aprobación en el servidor (no en el prompt), RLS propio en Postgres, auditoría encadenada.

---------------------------------------------------------------------

## 3. Arquitectura

```mermaid
flowchart LR
  subgraph Internet
    U[Navegador / API REST]
    C[Claude / Copilot<br/>clientes MCP en la nube]
    DNS[DNS externo<br/>crm.padel24seven.de]
  end
  subgraph AWS["AWS eu-central-1 · default VPC <DEFAULT_VPC_ID>"]
    subgraph AZ["Subred eu-central-1c · <SUBNET_ID_1C>"]
      subgraph EC2["EC2 t4g.small · Elastic IP · IMDSv2 · SSM · SG 80/443"]
        CAD[Caddy TLS<br/>Let's Encrypt]
        API[api<br/>REST + /mcp + /oauth + /.well-known]
        W[worker<br/>outbox, webhooks, jobs]
        AG[agents<br/>principales de agente]
        PG[(Postgres 18 + pgvector<br/>RLS forzado, sin puerto publicado)]
      end
      GPU[g6.xlarge Qwen<br/><GPU_INSTANCE_ID><br/>bajo demanda, sin endpoint público]
    end
    S3[(S3 backups<br/>pg_dump + WAL)]
    SSM[SSM Parameter Store<br/>secretos]
    BR[Bedrock EU<br/>tras verificación]
    BUD[Budgets + CloudWatch<br/>SNS/Lambda]
  end
  MIS[Mistral EU API<br/>opcional, con tu OK + DPA]
  GH[GitHub Actions<br/>OIDC]

  DNS --> CAD
  U --> CAD
  C -->|HTTPS 443, OAuth 2.1 + PKCE| CAD
  CAD --> API
  API --> PG
  W --> PG
  AG --> API
  W --> S3
  API --> SSM
  AG -->|interactivo| MIS
  AG -->|tras verificación| BR
  AG -.->|batch, solo con tu aprobación, IP privada misma AZ| GPU
  GH -->|SSM Run Command| EC2
  BUD -.->|para solo la GPU| GPU
```

Puntos clave:
- **Una sola escritura posible:** UI, REST, MCP y agentes llaman a la **capa de comandos**; esta valida permisos, aplica la política (auto / propuesta), escribe, audita y emite eventos al outbox, todo en una transacción.
- **Postgres sin puerto publicado**; roles `crm_owner` (migraciones), `crm_app` (sin BYPASSRLS, no superusuario), `crm_system` (outbox, verificación de auditoría, expiraciones). Autochequeo al arrancar.
- **Memoria (2 GiB):** Postgres ≈ 512 MB (`shared_buffers` ≈ 256 MB), resto para api/worker/agents/Caddy, 1-2 GB de swap. **No medido**: el hito A0 lo mide.
- **Endurecimiento:** IMDSv2 obligatorio, sin SSH (SSM Session Manager), SG solo 80/443, EBS cifrado, parches semanales por SSM, imágenes fijadas por digest y no-root.
- **Ubicación:** CRM en **eu-central-1c**, igual que la GPU: el tráfico privado en la misma AZ no paga la tarifa entre AZ ($0.01/GB).

---------------------------------------------------------------------

## 4. Modelo de datos

- **Tenancy:** `tenant_id uuid not null` en cada tabla; IDs UUIDv7; claves únicas y foráneas **compuestas con `tenant_id`** (una fila nunca apunta a otro tenant).
- **Tablas núcleo (MVP):** `accounts`, `contacts`, `pipelines`, `pipeline_stages`, `deals`, `activities`, `tasks`; después `leads`, `email_threads/messages`, `meetings`, `attachments`.
  Columnas comunes: `id`, `tenant_id`, `owner_id`, `team_id`, `custom jsonb`, `version`, `created_at/by`, `updated_at/by`, `deleted_at` (soft delete), `external_id/source` (importación idempotente), `search tsvector`. GDPR en contactos: `lawful_basis`, `consent_at`, `source`, `do_not_contact`.
- **Personalización dirigida por metadatos:** `object_definitions` y `field_definitions` (tipo, opciones, requerido, por defecto, `mcp_exposed`, `version`) más, **nuevo por la ingeniería inversa:** `sensitivity` (`normal | personal | restricted`), `ai_guidance` (texto del admin para los agentes/LLM) y `audit_logged` por objeto. Objetos estándar: columnas tipadas + `custom jsonb` validado; objetos personalizados: `records` + `record_links`.
- **Plataforma:** `users`, `tenants`, `memberships`, `teams`, `roles`, `role_permissions`, `field_rules`, `principals` (`user | agent | api_token | oauth_client`), `api_tokens`, `oauth_*`, `agent_runs`, `agent_steps`, `agent_proposals`, `llm_budgets`, `llm_calls` (solo metadatos), `audit_log`, `outbox`, `webhook_endpoints`, `webhook_deliveries`.
- **`agent_proposals` (ampliado):** `id`, `tenant_id`, `principal_id` (agente o cliente MCP), `on_behalf_of_user_id`, `command`, `target_object`, `target_id`, `arguments jsonb`, **`snapshot jsonb` (valores actuales de los campos tocados)**, **`summary` (una frase obligatoria)**, `status` (`pending | approved | rejected | executed | failed | conflict | expired`), `decided_by`, `decided_at`, `feedback`, `expires_at`.
- **Auditoría:** `audit_log` append-only con **cadena de hash** (`prev_hash`, `hash`), actor = usuario + `client_id` + `agent_id` + `proposal_id`; `audit verify` periódico con alarma.
- **Outbox y webhooks:** eventos en la misma transacción; entrega por el worker con reintentos; firma **HMAC-SHA256** de `timestamp.body`, cabeceras de id/nonce y tolerancia documentada de 5 minutos.
- **Vectores:** pgvector para notas/actividades (modelo de embeddings por decidir).

---------------------------------------------------------------------

## 5. Seguridad, RLS y RBAC

- **RLS forzado** (`ENABLE` + `FORCE ROW LEVEL SECURITY`) en todas las tablas de tenant. Contexto por transacción con `set_config(..., true)`: `app.tenant_id`, `app.user_id`, `app.actor_type`, `app.team_ids`, `app.perms`. **Sin contexto = sin filas** (denegar por defecto).
- **RBAC:** `acción × objeto × alcance` con `acción ∈ {read, create, update, delete, approve, export, admin}` y `alcance ∈ {own, team, all}`; reglas por campo (oculto / solo lectura). Roles por defecto: `owner`, `admin`, `sales_manager`, `sales_rep`, `read_only`, `agent_researcher`, `agent_drafter`.
- **Doble comprobación:** capa de comandos (autoritativa, buenos errores) + RLS (respaldo).
- **Derechos efectivos** = rol del usuario ∩ scope del token/cliente OAuth ∩ **perfil de herramientas MCP** ∩ sensibilidad del campo. Los agentes son **principales propios con roles mínimos**.
- **Tests bloqueantes en CI:** dos tenants, dos usuarios por rol; ningún cruce de tenant/propietario por SQL, REST, MCP ni agentes; fallo cerrado sin contexto.
- **Secretos** en SSM Parameter Store (SecureString, sin coste); nada en git ni en CDK. Sin telemetría a terceros. Sin contenido de prompts ni datos personales en logs.
- **Superficie pública** (`/mcp`, `/oauth/*`, `/.well-known/*`): rate limits por IP y por token, límites estrictos en registro de clientes, kill switches (global, por tenant, por token/cliente, por herramienta).

---------------------------------------------------------------------

## 6. Aprobaciones y agentes

- **Política por comando y tenant:** `auto` (p. ej. crear nota, crear tarea) o `propuesta` (actualizar oportunidad, cambiar etapa, datos de contacto, cualquier cosa de agentes externos). Política de tenant opcional: «toda escritura por MCP requiere aprobación».
- **Ciclo de una propuesta (adaptado de Twenty/HubSpot):**
  1. El agente o cliente MCP llama a un comando → la capa de comandos guarda `arguments`, el **snapshot** de los campos afectados y el **resumen** de una frase.
  2. Respuesta al asistente: `pending_approval` + `proposal_id` (no puede aprobar: **no existe herramienta de aprobar en MCP**).
  3. Un humano con permiso `approve` decide en la web: **aprobar** (puede editar solo los campos propuestos), **rechazar** con feedback.
  4. Al ejecutar: si los valores actuales ≠ snapshot → **`conflict`** con los valores nuevos (nunca sobrescribir a ciegas); si no → `executed` y auditoría con `proposal_id`.
  5. Caducidad configurable → `expired`.
  6. **Una propuesta = un registro**; los lotes generan N propuestas o una tarjeta que lista cada registro.
- **Agentes MVP:** *researcher* (al crear una cuenta, nota de investigación con fuentes) y *drafter* (borradores de seguimiento como actividad; **nunca envía**).
- **Runtime tolerante a colas:** `agent_runs`/`agent_steps` persistidos y reanudables; llamadas LLM como jobs con concurrencia por backend (**Qwen = 1**), leases, backoff con jitter, prioridades, deadlines, circuit breaker; estados `queued | waiting_for_model | running | waiting_for_budget | waiting_for_approval | done | failed`.
- **Presupuestos de tokens** por tenant/agente/día/mes con **parada dura** antes de cada llamada de pago.
- **Postura ante prompt injection:** todo lo que devuelve el CRM es dato no confiable; sin herramientas de enviar/borrar/exportar; propuestas para lo arriesgado; auditoría de argumentos.

---------------------------------------------------------------------

## 7. MCP para Claude y Copilot

- **Endpoint:** `https://crm.<dominio>/mcp`, **Streamable HTTP**, spec **2026-07-28** (SDK oficial TypeScript), puerto **443** (los conectores de Claude y Copilot Studio llegan desde sus nubes; no sirve una VPN ni otro puerto).
- **OAuth 2.1 con PKCE** (servidor de autorización embebido `oidc-provider` en Node): Protected Resource Metadata (RFC 9728) y `WWW-Authenticate` con `resource_metadata`; AS metadata (RFC 8414); `iss` en la respuesta (RFC 9207); resource indicators (RFC 8707) y validación de audiencia; registro de clientes: **CIMD (preferido)**, pre-registro y **DCR (obsoleto en la spec pero necesario para Copilot Studio)**. Access tokens cortos y refresh rotatorio.
- **PAT (`crmpat_…`)** solo para scripts/CLI, nunca para conectores.
- **MCP desactivado por defecto** por tenant; pantalla de consentimiento que muestra el **perfil de herramientas**; si cambian las herramientas → nuevo consentimiento.
- **Perfiles:** `read` (por defecto: `describe_schema`, `search_records`, `get_record`, `list_records`, `list_activities`, `get_pipeline`), `write-propose` (crear/actualizar → propuesta o auto según política; crear nota/tarea), `admin-propose` (proponer campos personalizados; post-MVP). **Sin borrar, sin merge, sin enviar, sin exportar, sin HTTP/código/ficheros.**
- **`describe_schema`:** modo índice (objetos + descripción) y modo detalle (campos, tipos, picklists, relaciones, **lectura/escritura del llamante**, **`ai_guidance`**). Solo campos `mcp_exposed` y nunca `restricted`.
- **Anotaciones** generadas desde el registro de comandos; `destructiveHint` solo en sobrescritura/borrado.
- **Límites:** token bucket por token/cliente **60 llamadas/min, ráfaga 10** (por defecto, ajustable), 10 escrituras/min, error MCP con segundos de espera + HTTP 429 `Retry-After`.
- **Configuración de clientes:** Claude (conector personalizado con la URL), VS Code/GitHub Copilot (`.vscode/mcp.json` tipo `http`), Copilot Studio (MCP con OAuth dinámico). Matriz de pruebas S1-S11 de `HANDOVER.md` §8.8 antes de cerrar el hito C.
- **Excepción GDPR:** lo que Claude/Copilot leen va a Anthropic/Microsoft; requiere opt-in por tenant y DPA.

---------------------------------------------------------------------

## 8. Infraestructura AWS

### 8.1 Estado actual de la cuenta (reportado por @aws, 5 dic 19:58 CET; no verificado por mí)
- Cuenta `<AWS_ACCOUNT_ID>`, **plan PAID**.
- Créditos: **$180** de créditos promocionales Free Tier (**$100** de alta válidos 1 nov 2026 → 1 nov 2027 + **4 × $20** de actividad); **$28.19** gastados en noviembre → **≈ $152 restantes**. Los créditos **excluyen Marketplace** → Claude en Bedrock **muy probablemente NO cubierto**; **Nova sí es elegible**. Caducidad de los $20 de actividad: **NO VERIFICADA**.
- GPU: `<GPU_INSTANCE_ID>`, **g6.xlarge, parada**; default VPC `<DEFAULT_VPC_ID>` (172.31.0.0/16), subred `<SUBNET_ID_1C>` (**eu-central-1c**); **un volumen gp3 de 130 GB ≈ $12.4/mes aunque esté parada**; sin Elastic IP (IP pública nueva en cada arranque); **sin AMIs ni snapshots propios = sin backup**.
- Default VPC: tres subredes /20 con IP pública automática.
- Bedrock: verificación **no completada**, sin caso de soporte; Claude → AccessDenied; Nova Lite → cuota diaria de tokens 0 (no ajustable); perfiles de inferencia EU visibles pero inutilizables.
- Budgets: `qwen-gross-guard` **$30** (para la GPU vía SNS + Lambda), `max-10-usd` **$30** (solo email), `qwen-net-guard` **$10** (neto de créditos). Además: alarma de parada por inactividad de 30 min y `poweroff` por systemd a las 4 h en la GPU.
- Gasto de diciembre hasta ahora: **$5.84 brutos**.
- Route 53: sin zonas ni dominios. Tienes **padel24seven.de** fuera de AWS.

### 8.2 Host: EC2 t4g.small (recomendado) vs Lightsail 2 GB (alternativa)

| | **EC2 t4g.small** | **Lightsail 2 GB** |
|---|---|---|
| Precio | $0.0192/h ≈ **$14.02/mes** + gp3 20 GB $1.90 + IPv4/Elastic IP $3.65 | **$12/mes** (2 vCPU, 60 GB SSD, 3 TB de transferencia, IPv4 incluida) |
| Fijo total (con S3 y alarmas, sin Route 53; cálculo) | **≈ $21.0** | **≈ $13.5** |
| IAM | **Rol de instancia** (sin claves en la máquina) | No admite rol IAM → claves de usuario IAM en la máquina |
| Despliegue | SSM Run Command (sin SSH) | Ruta SSM no verificada → SSH o agente propio |
| Camino privado a la GPU | Misma VPC y AZ (1c), gratis en la misma AZ | Requiere *VPC peering* de Lightsail con la default VPC |
| IP estable para DNS | Elastic IP (asociada cuesta lo mismo que la IP pública: $0.005/h) | IP estática de Lightsail (coste adjunta: **NO VERIFICADO**) |
| Elegible para tus créditos | EC2: sí según @aws (créditos generales) | **NO VERIFICADO** (revisar *Applicable products*) |

**RDS rechazado:** `db.t4g` solo soporta PostgreSQL ≤ 17 y RDS micro + host supera $30. **Postgres autogestionado** en el mismo host.

### 8.3 CDK (TypeScript, `aws-cdk-lib` 2.278.0, Apache-2.0)
Stacks: `NetworkStack` (**reutiliza la default VPC y la subred de 1c**; sin NAT, sin endpoints), `HostStack` (EC2, gp3 20 GB cifrado, Elastic IP, perfil de instancia, SG 80/443, ventana de mantenimiento SSM, user-data con Docker), `DataStack` (bucket S3 privado, versionado, SSE, solo TLS, ciclo de vida), `ConfigStack` (parámetros SSM vacíos; **ningún secreto en CDK/git**), `GuardStack` (budgets/alarmas del CRM, tema SNS), `CiStack` (proveedor OIDC de GitHub + rol de despliegue). Etiquetas: `project=crm`, `env`, `cost-center`. **No se ejecuta `cdk bootstrap`/`deploy` sin tu OK (hito A.5).** Terraform es BUSL (descartado); OpenTofu (MPL-2.0) sería alternativa.

### 8.4 CI/CD
GitHub Actions con **OIDC** (`aws-actions/configure-aws-credentials` v6.3.2, MIT), rol condicionado a repo/entorno; pipeline: lint + typecheck + unit + **tests de RLS en Postgres real** + gate de licencias → imágenes **arm64** → GHCR o ECR → `cdk diff` en PR / `cdk deploy` con aprobación manual → **despliegue por SSM Run Command** (`docker compose pull && up -d`) → smoke tests (`/healthz`, `tools/list` de MCP, `audit verify`) → rollback redeployando el digest anterior.

### 8.5 Backups
- `pg_dump` nocturno + **archivado continuo de WAL** (pgBackRest o WAL-G) a S3 (≈ $0.35-0.5/mes para 10-20 GB); retención 14 diarios + 8 semanales; **`make restore-drill`** obligatorio en el hito A y A.5.
- Snapshot EBS semanal del disco del CRM opcional ($0.054/GB-mes).
- **GPU: crear ya un snapshot del volumen de 130 GB** (hoy no hay ningún backup). Es acción tuya en la consola (o de @aws con tu orden); yo no toco AWS.
- RPO/RTO honestos: un solo host y una AZ → si se pierde, caída hasta restaurar.

### 8.6 Guardas de coste (presupuestos de cuenta = afectan al CRM)
Los tres budgets miran **toda la cuenta**: el gasto del CRM sumará en `qwen-gross-guard` ($30), que **para la GPU**. Con EC2 y el volumen GPU actual el fijo ya es ≈ $33.4 → **el guard saltaría cada mes aunque no uses la GPU** (no para el CRM, pero bloquea el batch de Qwen). Propuesta (**requiere tu aprobación; nada se cambia sin ella**):
1. Etiquetar todo: `project=crm` (host, disco, IP, S3) y `project=qwen` (GPU, su volumen, su IP) y **activar las cost allocation tags**.
2. Re-acotar `qwen-gross-guard` a `project=qwen` (o al ID de instancia) con el umbral que decidas.
3. Nuevo budget `crm-guard` filtrado por `project=crm`, **solo alertas** (50/80/100 % real y 100 % previsto). **Nunca una acción de budget que pare el host del CRM.**
4. Mantener un total de cuenta a $30 por email (renombrar `max-10-usd`, que hoy ya está en $30, a algo como `account-total-30`).
5. Mantener `qwen-net-guard` $10 (neto de créditos): mientras haya créditos elegibles apenas saltará; saltará con cargos no elegibles o cuando se acaben.
6. **Comprobar que la Lambda de parada solo actúa sobre `<GPU_INSTANCE_ID>`** y nunca sobre el host del CRM.
7. Además en el CRM: presupuestos de tokens con parada dura, límites del controlador GPU (por defecto ≤ 2 h/día, ≤ 10 h/mes), alarmas CloudWatch ($0.10 c/u: créditos de CPU, disco > 80 %, status check, edad del backup > 26 h, `audit verify` fallido). **Los datos de Budgets se actualizan hasta ~3 veces al día**: ningún guard es un tope duro por sí solo.

### 8.7 Dominio y DNS
- Opción A (recomendada si encaja con la marca): **subdominio de padel24seven.de** (p. ej. `crm.padel24seven.de`) con un registro **A** hacia la Elastic IP, en tu DNS actual. Caddy saca el certificado. Coste AWS: $0 extra (sin zona Route 53, ahorra $0.50/mes).
- Opción B: dominio nuevo (registro no cubierto por créditos; precio **NO VERIFICADO**).
- El dominio será también el **issuer OAuth**: cambiarlo después obliga a reconectar clientes MCP. Decidir antes del hito A.5.

### 8.8 Qwen como worker batch privado (requiere tu aprobación, punto por punto)
Diseño: CRM y GPU en la **misma subred de 1c**; la GPU **sin IP pública** y su SG abierto solo al SG del CRM; un `qwen-controller` en el CRM arranca **solo esa instancia** cuando hay trabajo batch, espera a `/v1/models`, procesa con concurrencia 1 y deja que la parada por inactividad la apague. Checklist (sí/no cada uno): (1) CRM en `<SUBNET_ID_1C>` (1c) — ya es el plan; (2) quitar la IP pública a la GPU y limitar su SG; (3) permiso `ec2:StartInstances/DescribeInstances` solo sobre `<GPU_INSTANCE_ID>`; (4) arranque automático dentro de los topes; (5) **volumen GPU: snapshot + reducir o borrar** (decisión de coste, §10). Si algo es «no», Qwen sigue manual por túnel SSH.

---------------------------------------------------------------------

## 9. Modelos

### 9.1 Situación hoy
Bedrock **no es utilizable** (verificación incompleta; Claude AccessDenied; Nova Lite cuota 0; perfiles EU inutilizables). **El primario del día 1 no puede ser Bedrock.**

### 9.2 Plan provisional (día 1 → verificación)
| Uso | Backend | Coste | Notas |
|---|---|---|---|
| Desarrollo y CI | **MockProvider** (CI) + **Ollama** local | $0 | Siempre disponible. |
| Interactivo (MCP/UI, agentes programados) | **Mistral EU** (`api.eu.mistral.ai`), **solo con tu OK y DPA** | Ministral 3 8B: $0.165/$0.165 por 1M (EU = 1.1×); Small 4: $0.165/$0.66. Ejemplo 20M entrada + 4M salida/mes: **$3.96** (8B) o **$5.94** (Small 4) | **Factura aparte (no AWS, no créditos, no cuenta para los budgets de AWS).** El plano de control de Mistral no es regional. Por agente `allow_external=true`, kill switch. Si dices que no: los agentes esperan en `waiting_for_model`. |
| Batch (rellenos, resúmenes de contexto largo) | **Qwen en la g6.xlarge** (tras aprobar §8.8) | $1.0064/h de GPU | Concurrencia 1, topes de horas. |

### 9.3 Tras la verificación de Bedrock
- **Primario:** **Nova Lite** ($0.078/$0.312 por 1M; ejemplo mensual 20M + 4M = **$2.81**) o **Nova Micro** ($0.046/$0.184; **$1.66**) — **elegibles para créditos** según @aws.
- **Qwen3 32B en Bedrock** ($0.20/$0.79; **$7.16** el ejemplo): solo in-region, 32K de contexto; elegibilidad de créditos **NO VERIFICADA** (fila Bedrock normal, no Marketplace).
- **Claude** (Haiku 5.5 $0.11/$0.55 EU): facturado como Marketplace → **probablemente sin créditos**; solo para evaluación de calidad si lo quieres pagar.
- Solo perfiles **in-region o `eu.`**; **denegar `global.`** por IAM.
- Endpoint compatible con OpenAI (`bedrock-mantle.eu-central-1.api.aws/v1`) → el mismo `LlmProvider` sirve para Bedrock, Mistral, Ollama y Qwen.

### 9.4 Paso para ti: caso de soporte de Bedrock
1. Consola AWS → **Support Center → Create case** (cuenta y facturación / servicio Bedrock): pedir completar la **verificación de la cuenta para Amazon Bedrock** y **subir la cuota diaria de tokens de Nova Lite/Micro en eu-central-1** (hoy 0), indicando uso: CRM interno, EU, bajo volumen.
2. Revisar **Billing → Credits → Applicable products** (¿Bedrock Nova? ¿Lightsail? ¿Qwen3 32B?).
3. Cuando esté listo: prueba de ≈ $0.10 por familia de modelo y anotar latencia/tokens (hito A0).

### 9.5 Enrutado y fallback
1. Interactivo → Bedrock Nova (cuando exista) → si no disponible: Mistral EU solo para agentes permitidos → si no: cola.
2. Batch → Bedrock → Qwen GPU si está aprobada.
3. Presupuestos de tokens antes de cada llamada; `llm_calls` solo metadatos.
4. Circuit breaker por backend; reintentos con backoff en 429/5xx.

---------------------------------------------------------------------

## 10. Costes y duración de los créditos

### 10.1 Líneas (USD/mes, lista; cálculo sobre precios verificados)
| Línea | Coste |
|---|---|
| CRM fijo EC2 t4g.small (cómputo 14.02 + gp3 20 GB 1.90 + Elastic IP 3.65 + S3 ≈ 0.35-0.5 + alarmas/logs ≈ 1.0) | **≈ $21.0** |
| CRM fijo Lightsail 2 GB (12.00 + S3 + alarmas) | **≈ $13.5** |
| **Volumen GPU 130 GB tal cual** (130 × 0.0952) | **$12.38** |
| Volumen GPU recreado a 60 GB / 40 GB (gp3 no se puede reducir en sitio: snapshot → volumen nuevo → copiar) | $5.71 / $3.81 |
| Volumen GPU borrado tras snapshot (snapshot $0.054/GB-mes; solo bloques usados → **como máximo** 130 × 0.054) | **≤ $7.02** (real: depende del uso del disco, NO VERIFICADO) |
| Hora de GPU g6.xlarge | $1.0064/h (2 h = $2.01) |
| Tokens Bedrock Nova Lite (ejemplo 20M + 4M) | $2.81 (cuando esté verificado) |
| Mistral EU (ejemplo) | $3.96-5.94, **fuera de AWS** |
| Transferencia de datos a Internet | **NO VERIFICADA** (no extraída; para un CRM pequeño se espera baja) |

### 10.2 Escenarios (solo factura AWS)
| Escenario | Fijo CRM | GPU volumen | GPU horas | Tokens AWS | **Total AWS** | ¿≤ $30? |
|---|---|---|---|---|---|---|
| E1 EC2 + volumen GPU tal cual, sin uso GPU | 21.0 | 12.4 | 0 | 0 | **≈ $33.4** | ❌ |
| E2 EC2 + volumen tal cual + 2 h GPU | 21.0 | 12.4 | 2.01 | 0 | **≈ $35.4** | ❌ |
| **E3 EC2 + volumen GPU recreado a 60 GB + 2 h GPU** | 21.0 | 5.7 | 2.01 | 0 | **≈ $28.7** | ✅ (margen ≈ $1.3) |
| E3b = E3 + Nova Lite tras verificación | 21.0 | 5.7 | 2.01 | 2.81 | ≈ $31.5 | ❌ (sin horas GPU: ≈ $29.5 ✅) |
| E4 EC2 + GPU solo como snapshot, sin uso GPU | 21.0 | ≤ 7.0 | 0 | 0 | **≤ $28.0** | ✅ |
| L1 Lightsail + volumen GPU tal cual + 2 h GPU | 13.5 | 12.4 | 2.01 | 0 | **≈ $27.9** | ✅ |
| **L2 Lightsail + volumen GPU 60 GB + 2 h GPU** | 13.5 | 5.7 | 2.01 | 0 | **≈ $21.2** | ✅ |
| L2b = L2 + Nova Lite | 13.5 | 5.7 | 2.01 | 2.81 | ≈ $24.0 | ✅ |

Sumar Mistral EU (≈ $4-6) si lo autorizas: no cuenta para AWS, pero sí para tu gasto total.

### 10.3 Duración de los créditos (≈ $152; el de $100 caduca el 1 nov 2027)
| Gasto AWS/mes | Meses que duran $152 |
|---|---|
| $35.4 (E2) | ≈ 4.3 |
| $33.4 (E1) | ≈ 4.6 |
| $28.7 (E3) | ≈ 5.3 |
| $28.0 (E4) | ≈ 5.4 |
| $27.9 (L1) | ≈ 5.4 |
| $24.0 (L2b) | ≈ 6.3 |
| $21.2 (L2) | ≈ 7.2 |

Ojo: **los créditos ya se están gastando** (el volumen GPU solo son ≈ $12.4/mes; $5.84 brutos en diciembre a día 5). Si el CRM arranca en enero, partirá de menos de $152. Para llegar a noviembre 2027 haría falta ≈ $13/mes: solo cerca con Lightsail + GPU en snapshot y sin horas GPU.

### 10.4 Recomendación de coste
- **Si aceptas tocar el volumen GPU:** **EC2 t4g.small + snapshot del volumen GPU y recrearlo a ≈ 60 GB (E3)** o dejar la GPU solo como snapshot hasta que haga falta (E4). Cabe en $30 con poco margen; tokens Bedrock solo con horas GPU ≈ 0.
- **Si no quieres tocar la GPU:** **Lightsail (L1)** es la única opción por debajo de $30.
- **Si quieres EC2 + GPU tal cual:** hay que **subir el presupuesto a ≈ $40** (tu aprobación) o aceptar que `qwen-gross-guard` salte cada mes.

---------------------------------------------------------------------

## 11. Hitos y criterios de aceptación

**Orden: J0 → A0 → A → A.5 → B → C → D → E (MVP). Parada y revisión contigo tras cada uno. Ningún recurso AWS antes de A.5 y tu OK explícito.**

| Hito | Contenido | Aceptación |
|---|---|---|
| **J0 — acciones tuyas** | Caso de soporte de Bedrock (§9.4); *Applicable products*; snapshot del volumen GPU; decidir host (E3/E4/L1/L2) y presupuesto; aprobar re-scope de budgets (§8.6); Mistral sí/no + DPA; dominio. | Respuestas registradas en `docs/decisions.md`. |
| **A0 — spikes (local)** | Medir RAM/CPU del bundle en arm64 (QEMU o 1 h de t4g.small con tu OK ≈ $0.02); spikes OAuth/MCP (filas 1-6 de la matriz); si Bedrock ya está verificado: prueba Nova Lite/Qwen3 32B. | `docs/spikes.md`; stack confirmado; memoria cabe o hay plan B. |
| **A — cimientos (local)** | Repo, CI con gate de licencias, schema + RLS + roles, auth, capa de comandos, auditoría, outbox + cola, Compose con Caddy, script de backup + `restore-drill` local. | Tests RLS verdes (cruce de tenant imposible, fallo cerrado); restore local funciona. |
| **A.5 — landing zone AWS (con tu OK)** | Stacks CDK en default VPC / subred 1c, rol OIDC, Elastic IP + DNS, budgets/alarmas del CRM + etiquetas, bucket S3, SSM, despliegue por SSM. | `cdk diff` limpio; despliegue desde GitHub sin claves; email de budget de prueba; **restore desde S3**; coste proyectado en `docs/cost-report.md` dentro del escenario elegido. |
| **B — dominio + API + CSV + personalización** | Objetos núcleo, campos/objetos personalizados con `sensitivity` y `ai_guidance`, importación CSV idempotente. | CRUD vía comandos con auditoría; importación repetible sin duplicados. |
| **C — aprobaciones + MCP + OAuth** | Propuestas con snapshot/conflicto; MCP con perfiles, `describe_schema` índice/detalle, rate limits; OAuth (CIMD + pre-registro + DCR), PAT. | Matriz S1-S11 contra el host AWS (Claude, VS Code Copilot, Copilot Studio); **un cambio concurrente produce `conflict`**; ninguna herramienta MCP aprueba ni borra. |
| **D — UI web mínima** | Listas, fichas, bandeja de aprobaciones, clientes conectados/tokens. | Aprobar/rechazar/editar campos propuestos desde la UI. |
| **E — agentes + enrutado LLM (MVP)** | `LlmProvider` (Mock, Ollama, Mistral EU, Bedrock, Qwen), presupuestos, runtime en cola, 2 agentes, GDPR. | Con backend disponible: nota de investigación con fuentes en < 2 min; presupuesto agotado → `waiting_for_budget` sin llamada de pago; backend caído → cola + breaker; `dsr erase` funciona y `audit verify` pasa. |
| F-H (post-MVP) | Correo/calendario, leads, búsqueda, memoria, worker Qwen privado (§8.8), WAF/ALB/RDS si cambia el presupuesto. | Por definir. |

---------------------------------------------------------------------

## 12. Riesgos

- **Presupuesto:** hoy no cabe (EC2 + volumen GPU ≈ $33.4 fijo). Mitigación: decisión en J0 (§10.4), guards por etiquetas, informe mensual.
- **Budgets de cuenta:** el CRM puede disparar la parada de la GPU; si la Lambda no filtra por instancia, podría parar el CRM. Mitigación: §8.6 puntos 2-6.
- **Bedrock bloqueado indefinidamente:** mitigado con Mock/Ollama/Mistral EU/Qwen y runtime en cola; sin Mistral, los agentes esperan.
- **Créditos:** Claude (Marketplace) probablemente no cubierto; elegibilidad de Lightsail y Qwen3 32B sin verificar; caducidad de los $20 desconocida.
- **GPU sin backup:** hoy no hay snapshot ni AMI. Mitigación: snapshot ya.
- **Un host, una AZ:** caída hasta restaurar; simulacro de restauración obligatorio.
- **Memoria 2 GiB:** sin medir; A0.
- **Residencia:** Mistral (plano de control no regional), Claude/Copilot vía MCP envían datos a terceros → opt-in y DPA; solo perfiles Bedrock in-region/EU.
- **Superficie pública** (`/mcp`, `/oauth`) y **errores de RLS**: tests bloqueantes, rate limits, kill switches.
- **Spec MCP en movimiento** (DCR obsoleto en 2026-07-28 pero Copilot Studio lo necesita): soportar CIMD + pre-registro + DCR.
- **Deriva de precios:** todo es precio de lista leído el 5 dic 2026.
- **Ingeniería inversa:** análisis estático, cobertura parcial; los servidores alojados solo por documentación.

---------------------------------------------------------------------

## 13. Decisiones pendientes y preguntas

1. **Host + volumen GPU:** ¿E3 (EC2 + GPU 60 GB), E4 (EC2 + GPU solo snapshot), L1/L2 (Lightsail) o subir el presupuesto a ≈ $40?
2. **¿Qué ocupa realmente el volumen GPU de 130 GB?** (define el tamaño mínimo y el coste real del snapshot).
3. **Budgets:** ¿apruebas etiquetar y re-acotar `qwen-gross-guard`, crear `crm-guard` (solo alertas) y renombrar `max-10-usd`? ¿Umbrales?
4. **Lambda de parada:** ¿filtra por `<GPU_INSTANCE_ID>`? (hay que confirmarlo antes de poner el CRM en la cuenta).
5. **Bedrock:** ¿abres tú el caso de soporte esta semana? ¿Modelo inicial Nova Lite o Micro?
6. **Créditos:** ¿qué dice *Applicable products* (Lightsail, Nova, Qwen3 32B)? ¿Cuándo caducan los 4 × $20?
7. **Mistral EU:** ¿sí o no como interactivo provisional? ¿Qué agentes? ¿Quién firma el DPA?
8. **Qwen batch privado:** ¿apruebas los puntos 2-5 de §8.8?
9. **Dominio:** ¿`crm.padel24seven.de` (¿es la marca correcta para el CRM de tu empresa?) o dominio nuevo?
10. **Stack:** ¿Node/TypeScript (recomendado) o Rust?
11. **Staging:** ¿segundo proyecto Compose en el mismo host o nada hasta probar conectores?
12. **Idioma(s)** de la UI y borradores, tamaño del equipo, modelo/dimensión de embeddings.
13. **Presupuesto de tokens** mensual (sugerido ≤ $3-5) y tope de horas GPU (sugerido ≤ 2 h/día, ≤ 10 h/mes).
