/**
 * The "allow the AI to change the appearance" switch — how the two tools are made to
 * exist only while it is on.
 *
 * ── what broke ──────────────────────────────────────────────────────────────
 *
 * The switch used to be one option: `ctx.tools.register(tool, { when: () => permitted() })`.
 * DSH 0.2.3 removed it (its guide `v0.2.3-alpha.2/tool-registry-roots` lists
 * "`register(tool, { when })` … are removed"), and `register` now takes a single
 * argument and silently ignores a second. Nothing threw, nothing warned, and the tools
 * stayed in the model's table with `agentAccess: false` — a switch that reads "off"
 * while granting access. An authorisation that silently does nothing is worse than one
 * that is missing, because the page still offers it.
 *
 * ── what this does instead ──────────────────────────────────────────────────
 *
 * REGISTERS THE TOOLS ONLY WHILE THE SWITCH IS ON, and unregisters them when it goes
 * off. `register` returns the disposer that removes the definition and its guidance
 * section, so the pair is the switch itself:
 *
 *   on  → two `register` calls, their disposers kept;
 *   off → those disposers run, and the names stop existing for the model.
 *
 * `agentAccess` is ONE value for the whole deployment — the settings page writes a
 * single boolean, not a per-Agent grant — so "should these exist" is a property of the
 * plugin, not of whichever Agent is asking. That is why this needs no per-Agent
 * container: the harness's `AgentToolRegistry` would express "this Agent sees it, that
 * one does not", which is not a distinction this switch can make.
 *
 * The cost, stated honestly: a registry change is not retroactive for a step already
 * being built. `AgentLoop.preStep` captures the step's tool table with
 * `ToolStep.capture` before anything else, so a toggle lands on the NEXT step — the same
 * one-step latency `when` had, which was also read while a step was assembled.
 *
 * ── failing closed ──────────────────────────────────────────────────────────
 *
 * Every failure path leaves the tools UNREGISTERED: a store that cannot be read, a
 * `register` that throws, a `permitted()` that rejects. Hiding the tools is recoverable
 * by flipping the switch again; granting them wrongly is not something the user can
 * notice.
 */
import type { ThemeTool } from './tools'

/**
 * The `ctx` surface this module reads.
 *
 * Structural rather than Cordis's own `Context`: `tools.register` and `effect` are all
 * it touches, and naming the whole type would tie the file to one release's module graph
 * for two members (./index passes `any` for the same reason).
 */
export interface GateContext {
  readonly tools: {
    /**
     * Register one definition and answer the disposer that removes it — the switch is
     * this return value, held while the switch is on and called when it goes off.
     */
    register(tool: ThemeTool): () => void
  }
  effect(execute: () => unknown, label: string): unknown
}

/**
 * Install the switch, and return a way to re-evaluate it.
 *
 * `recheck` is called once at install and again on every `tools/change` and after each
 * settings write; it is idempotent, so calling it when nothing changed costs one store
 * read and no registry traffic.
 */
export function installToolGate(
  ctx: GateContext,
  tools: readonly ThemeTool[],
  permitted: () => Promise<boolean>,
  onUnavailable: (reason: string) => void,
): () => Promise<void> {
  /** Disposers of the tools that are currently registered; empty means "the switch is off". */
  let live: Array<() => void> = []
  /** The in-flight evaluation, so two bursts of events cannot interleave a
   *  register/unregister pair and leave the registry with a duplicate or a gap. */
  let running: Promise<void> | null = null

  const apply = async (): Promise<void> => {
    let allow: boolean
    try {
      allow = await permitted()
    } catch {
      // A store that cannot be read fails CLOSED — the same rule the switch's own
      // reader in ./index follows.
      allow = false
    }
    if (allow === (live.length > 0)) return
    if (allow) {
      const disposers: Array<() => void> = []
      try {
        for (const tool of tools) disposers.push(ctx.tools.register(tool))
      } catch (e) {
        // A half-registered pair is worse than none: one tool the model can call while
        // the user believes the switch is off. Undo, then say so.
        for (const dispose of disposers) {
          try { dispose() } catch { /* already gone */ }
        }
        onUnavailable(`could not register the agent tools: ${e instanceof Error ? e.message : String(e)}`)
        return
      }
      live = disposers
      return
    }
    for (const dispose of live) {
      try { dispose() } catch { /* already gone */ }
    }
    live = []
  }

  const recheck = (): Promise<void> => {
    // Serialised rather than merely concurrent: the decision is "make the registry
    // match the switch", and two overlapping runs could each read a different value and
    // both act on it. Chaining keeps the LAST read the one the registry ends up on.
    running = (running ?? Promise.resolve()).then(apply, apply)
    return running
  }

  void recheck()
  return recheck
}

/** The switch as the store spells it — the one value both halves read. */
export function gateOpen(agentAccess: unknown): boolean {
  // Only an explicit `true` opens it, which is ./schema's rule for the field and the
  // reason a hand-edited `"yes"` cannot grant access.
  return agentAccess === true
}
