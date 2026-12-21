import type { TicketType, RiskCategory, Severity } from "./types.js";

export const TICKET_TYPE_KEYWORDS: Record<TicketType, string[]> = {
  bug: ["bug", "error", "fix", "fixed", "fixing", "arreglar", "falla", "crash", "crashed", "crashing", "crashea", "crashear", "crasheo", "fallando", "bugfix", "hotfix", "roto", "no funciona", "defect", "defecto", "regresión", "regresiones", "regression", "null pointer"],
  feature: ["feature", "agregar", "añadir", "add", "added", "adding", "implementar", "implement", "implemented", "implementing", "implementation", "implementación", "implementado", "implementada", "crear", "create", "created", "creating", "creation", "nueva", "nuevo", "new", "soportar", "support", "supported", "exportación", "exportaciones", "exportar", "exportado", "export", "exported", "exporting"],
  refactor: ["refactor", "refactoring", "refactored", "refactorizar", "refactorización", "reorganizar", "cleanup", "limpiar", "simplificar", "simplify", "rename", "renamed", "renaming", "renombrar"],
  technical_debt: ["deuda técnica", "technical debt", "tech debt", "legacy", "deprecate", "deprecated", "deprecado", "obsoleto", "workaround", "parche", "todo"],
  spike: ["spike", "investigar", "investigate", "investigated", "investigating", "research", "researching", "explorar", "explore", "explored", "poc", "proof of concept", "prueba de concepto", "evaluar", "evaluate", "evaluated"],
  infrastructure: ["infra", "infrastructure", "infraestructura", "deploy", "deployed", "deploying", "deployment", "despliegue", "kubernetes", "docker", "dockerfile", "dockerizar", "deployar", "ci/cd", "pipeline", "terraform", "servidor", "server", "migración", "migraciones", "migration", "migrar"],
  security: ["security", "seguridad", "vulnerable", "vulnerability", "vulnerabilities", "vulnerabilidad", "cve", "xss", "csrf", "injection", "inyección", "inyecciones", "encrypt", "encrypted", "encryption", "cifrar", "owasp", "rate limiting", "rate limit"],
  performance: ["performance", "rendimiento", "slow", "slower", "slowly", "lento", "latency", "latencies", "latencia", "optimizar", "optimize", "optimized", "throughput", "memory leak", "cache", "cached", "cacheado", "caché"],
};

export const RISK_CATEGORY_KEYWORDS: Record<RiskCategory, string[]> = {
  auth: ["login", "oauth", "oauth2", "sso", "auth", "authn", "authz", "authenticate", "authenticated", "authorization", "authorize", "authorized", "autenticación", "authentication", "permiso", "permission", "sesión", "sesiones", "session", "token", "jwt", "password", "contraseña"],
  payments: ["pago", "payment", "stripe", "paypal", "checkout", "billing", "facturación", "suscripción", "suscripciones", "subscription", "cobro", "invoice"],
  security: ["security", "seguridad", "xss", "csrf", "injection", "inyección", "inyecciones", "vulnerable", "vulnerability", "vulnerabilities", "vulnerabilidad", "encrypt", "encrypted", "encryption", "cifrar", "sensible", "pii", "rate limiting"],
  database: ["schema", "esquema", "migración", "migraciones", "migration", "base de datos", "database", "tabla", "table", "índice", "index", "indices", "indexing", "query", "queries", "consulta", "drop", "dropped", "dropping", "alter", "altered"],
  infrastructure: ["deploy", "deployar", "despliegue", "infra", "infrastructure", "kubernetes", "docker", "dockerizar", "server", "servidor", "ci/cd", "pipeline", "dns", "load balancer"],
  "data-loss": ["borrar", "delete", "deleted", "deleting", "drop", "dropped", "eliminar", "purge", "purged", "wipe", "truncate", "truncated", "overwrite", "sobrescribir", "pérdida de datos", "data loss"],
  "external-provider": ["api externa", "external api", "integración", "integraciones", "integration", "webhook", "third-party", "tercero", "proveedor", "provider", "sdk"],
};

export const RISK_BASE_SEVERITY: Record<RiskCategory, Severity> = {
  auth: "high", payments: "high", security: "high", database: "medium",
  infrastructure: "medium", "data-loss": "high", "external-provider": "medium",
};

export const DEPENDENCY_INFERENCE: { match: string[]; implies: string[] }[] = [
  { match: ["login con google", "login google", "google login", "oauth google", "iniciar sesión con google"], implies: ["OAuth", "Session Management", "User Service", "Frontend Login Flow"] },
  { match: ["login", "sign in", "iniciar sesión", "autenticación", "authentication"], implies: ["Session Management", "User Service"] },
  { match: ["pago", "payment", "checkout", "stripe"], implies: ["Payment Gateway", "Webhook Handling", "Billing Service"] },
  { match: ["notificación", "notificaciones", "notification", "email", "correo"], implies: ["Notification Service", "Email Provider"] },
  { match: ["upload", "uploaded", "uploading", "subir archivo", "file upload", "adjuntar"], implies: ["File Storage", "Upload Validation"] },
  { match: ["búsqueda", "search", "searching", "filtrar", "filter", "filtered", "filtering"], implies: ["Search/Index Layer", "Pagination"] },
  { match: ["migración", "migration", "migrar"], implies: ["DB Migration Tooling", "Backup/Restore"] },
];

export const EXPLICIT_DEPENDENCY_MARKERS = ["depends on", "depende de", "bloqueado por", "blocked by", "requires", "requiere", "requieren", "después de", "luego de"];

export const QUALITY_CHECKS: { field: string; severity: Severity; weight: number; present: string[]; reason: string; recommendation: string }[] = [
  { field: "acceptance_criteria", severity: "high", weight: 15, present: ["acceptance criteria", "criterios de aceptación", "definition of done", "done when", "aceptación", "aceptaciones"], reason: "No hay criterios de aceptación claros", recommendation: "Definir condiciones medibles de 'terminado' antes de implementar" },
  { field: "rollback_plan", severity: "medium", weight: 10, present: ["rollback", "reversión", "reversiones", "revertir", "feature flag"], reason: "No se menciona plan de rollback", recommendation: "Documentar cómo revertir el cambio si falla en producción" },
  { field: "dependencies", severity: "medium", weight: 10, present: ["depende", "dependen", "dependencia", "dependencias", "depends", "dependency", "dependencies", "bloqueado", "blocked", "requiere", "requieren", "requires"], reason: "No se declaran dependencias", recommendation: "Listar dependencias técnicas y de otros equipos" },
  { field: "edge_cases", severity: "medium", weight: 10, present: ["edge case", "caso límite", "casos borde", "cuando falla", "si falla", "burst"], reason: "No se describen casos límite", recommendation: "Enumerar errores, estados vacíos y límites" },
  { field: "constraints", severity: "low", weight: 5, present: ["constraint", "restricción", "restricciones", "límite", "no debe", "must not", "deadline", "target"], reason: "No se declaran restricciones", recommendation: "Indicar restricciones de tiempo, datos o compatibilidad" },
  { field: "testing_requirements", severity: "medium", weight: 10, present: ["test", "testing", "tested", "tester", "testear", "testeo", "retest", "prueba", "qa", "cobertura", "coverage", "load test"], reason: "No se especifican requisitos de testing", recommendation: "Definir qué pruebas validan el cambio" },
  { field: "success_metrics", severity: "low", weight: 5, present: ["métrica", "metric", "kpi", "success metric", "medir", "measure", "measured", "measurement", "target"], reason: "No hay métricas de éxito", recommendation: "Definir cómo se medirá el éxito del cambio" },
];
