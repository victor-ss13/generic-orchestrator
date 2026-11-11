/**
 * Modo de validação de um run (`--validation`). `full` (padrão) mantém o comportamento anterior; `build-only`
 * nega `dotnet test` ao Developer e ao Tester da pista Claude (imposto por permissão) e vira recomendação na pista
 * do Antigravity (o `agy` não tem allow-list: pendência 23). O texto livre da tarefa NUNCA define o modo.
 */
export const MODOS_VALIDACAO = ['build-only', 'full'] as const;
export type ModoValidacao = (typeof MODOS_VALIDACAO)[number];
