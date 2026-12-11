package io.orbitd.android.composer

/**
 * Kotlin mirror of `@orbit/shared` `providerTransport.ts`.
 *
 * How each built-in runtime's engine process is driven across a session's turns and whether
 * mid-turn steering is supported (gated on runner capabilities).
 */
internal object ProviderTransport {
    const val STREAM_JSON = "stream-json"
    const val JSON_RPC = "json-rpc"
    const val ONE_SHOT = "one-shot"

    const val SESSION_CODEX_STEER_V1 = "session-codex-steer-v1"
    const val SESSION_ANTIGRAVITY_STEER_V1 = "session-antigravity-steer-v1"
    const val SESSION_KIMI_STEER_V1 = "session-kimi-steer-v1"
    const val SESSION_DSH_STEER_V1 = "session-dsh-steer-v1"
    const val SESSION_PI_STEER_V1 = "session-pi-steer-v1"
    const val SESSION_CURRENT_WORK_ROUTING_V1 = "session-current-work-routing-v1"
    const val SESSION_CLAUDE_STEER_WITHDRAW_V1 = "session-claude-steer-withdraw-v1"

    val PROVIDER_TRANSPORTS: Map<String, String> = mapOf(
        ProviderEngines.CLAUDE to STREAM_JSON,
        ProviderEngines.CODEX to JSON_RPC,
        ProviderEngines.KIMI to JSON_RPC,
        ProviderEngines.DSH to JSON_RPC,
        ProviderEngines.CURSOR to JSON_RPC,
        ProviderEngines.GROK to JSON_RPC,
        ProviderEngines.PI to JSON_RPC,
        ProviderEngines.OPENCODE to ONE_SHOT,
        ProviderEngines.ANTIGRAVITY to JSON_RPC,
    )

    private sealed interface SteerRule {
        data object Always : SteerRule
        data object Never : SteerRule
        data class Capability(val token: String) : SteerRule
    }

    private val MID_TURN_STEER: Map<String, SteerRule> = mapOf(
        ProviderEngines.CLAUDE to SteerRule.Always,
        ProviderEngines.CODEX to SteerRule.Capability(SESSION_CODEX_STEER_V1),
        ProviderEngines.KIMI to SteerRule.Capability(SESSION_KIMI_STEER_V1),
        ProviderEngines.DSH to SteerRule.Capability(SESSION_DSH_STEER_V1),
        ProviderEngines.OPENCODE to SteerRule.Never,
        ProviderEngines.ANTIGRAVITY to SteerRule.Capability(SESSION_ANTIGRAVITY_STEER_V1),
        ProviderEngines.CURSOR to SteerRule.Never,
        ProviderEngines.GROK to SteerRule.Never,
        ProviderEngines.PI to SteerRule.Capability(SESSION_PI_STEER_V1),
    )

    fun supportsSessionCurrentWorkRouting(declaredCapabilities: Collection<String>? = null): Boolean =
        declaredCapabilities.orEmpty().any { it.trim().lowercase() == SESSION_CURRENT_WORK_ROUTING_V1 }

    fun supportsMidTurnSteer(runtime: String, declaredCapabilities: Collection<String>? = null): Boolean =
        when (val rule = MID_TURN_STEER[runtime]) {
            SteerRule.Always -> true
            SteerRule.Never, null -> false
            is SteerRule.Capability -> declaredCapabilities.orEmpty().any { it.trim().lowercase() == rule.token }
        }

    fun runtimeTakesMidTurnSteer(runtime: String): Boolean {
        val rule = MID_TURN_STEER[runtime] ?: return false
        return rule != SteerRule.Never
    }

    fun supportsTargetBoundCurrentWorkSteer(
        runtime: String,
        declaredCapabilities: Collection<String>? = null,
    ): Boolean = supportsSessionCurrentWorkRouting(declaredCapabilities) &&
        supportsMidTurnSteer(runtime, declaredCapabilities)

    fun supportsSteerWithdraw(runtime: String, declaredCapabilities: Collection<String>? = null): Boolean =
        runtime == ProviderEngines.CLAUDE &&
            declaredCapabilities.orEmpty().any { it.trim().lowercase() == SESSION_CLAUDE_STEER_WITHDRAW_V1 }
}
