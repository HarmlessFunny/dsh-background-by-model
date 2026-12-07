/**
 * Who may call the plugin's own RPC channel — decided in one place, for every
 * harness this build runs on.
 *
 * Two generations of the harness answer this question, and they answer it with
 * different names:
 *
 *   - **0.2.3 and later** admit a request BEFORE a route handler runs: the route
 *     declares an auth policy (ours takes the default, `required`), the
 *     WebServer's own fence turns the request's credential into a Peer, and the
 *     handler receives that Peer as its third argument. The connection service's
 *     `requestRejection` is gone — `admit` answers `{ peer } | { rejection }`
 *     instead.
 *   - **0.2.2 and earlier** had no route policy at all, so a route that wanted a
 *     fence asked `connection.requestRejection(req)` itself and wrote the status
 *     back.
 *
 * Why this is its own module rather than three lines in ./index: getting it wrong
 * is INVISIBLE. A call to a method the running harness does not have throws inside
 * the handler, and the WebServer answers that throw with a bare `400` — no body, no
 * log line, and the panel shows every subsequent failure as "the image host did not
 * answer for that address". That is what shipped in 0.12.6: the route called
 * `requestRejection`, 0.2.3-alpha.4 does not have it, and the whole channel died.
 * So the decision is pure, it is checked without a harness (`check:node`), and it
 * fails CLOSED when it cannot recognise what it has been handed.
 *
 * Nothing here touches the DOM, Node or Cordis — the same rule ./schema and
 * ./preset follow, for the same reason: it has to be readable on plain `node`.
 */

/** The rejection statuses the fence can answer with, as the WebServer spells them. */
export type AdmissionStatus = 401 | 403 | 503

/**
 * The part of a Peer this module reads.
 *
 * Structural rather than the harness's own `PeerScope`: a principal is what the
 * decision is about, and taking the whole type would tie this file to one release's
 * module graph for a single field.
 */
export interface PeerLike {
  readonly principal?: { readonly kind?: string } | undefined
}

/**
 * The two shapes the connection service has offered, both optional.
 *
 * A harness has exactly one of them; a harness with neither is a harness this build
 * has never been tested against, and the answer to that is refusal rather than
 * guessing (see `admissionStatus`).
 */
export interface Admitter {
  /**
   * 0.2.3+: Host/Origin fence plus the registered credential verifiers, answered
   * as either the Peer that was admitted or the status that refused it.
   */
  admit?: (request: unknown) => { readonly peer?: PeerLike | undefined; readonly rejection?: AdmissionStatus | undefined } | undefined
  /** 0.2.2 and earlier: just the status, and `undefined` for "come in". */
  requestRejection?: (request: unknown) => AdmissionStatus | undefined
}

/**
 * The status to answer with, or `undefined` to let the request through.
 *
 * The order is the whole design:
 *
 *   1. **A Peer was handed to the handler** — 0.2.3+, where the route's own policy
 *      already ran the credential and Host/Origin fences. Asking `admit` again would
 *      re-run a verifier that has already answered, so this is not a fallback but the
 *      primary path. What is left is ours to decide: the profile is one person's
 *      appearance, so only the OWNER may change it, and a shared-session viewer
 *      (a non-owner principal) is refused.
 *   2. **`admit` exists** — the same harness, reached without a Peer. Only reachable
 *      if a route were registered with `anonymous`, which ours is not; kept so the
 *      answer does not depend on which of the two the caller happens to know.
 *   3. **`requestRejection` exists** — the older generation, whose fence is ours to
 *      ask.
 *   4. **Neither** — an unrecognised harness. Fail closed: a channel with no fence is
 *      not a channel this build will serve, and `403` says that without pretending
 *      the credential was wrong.
 *
 * An `admit`/`requestRejection` that THROWS is also a refusal, for the same reason a
 * missing one is: the fence could not produce an answer, and "no answer" is not
 * "yes". It is not re-thrown because the WebServer would turn it into the bare empty
 * `400` that made this bug so hard to see in the first place.
 */
export function admissionStatus(
  connection: Admitter | undefined,
  request: unknown,
  peer: PeerLike | undefined,
): AdmissionStatus | undefined {
  if (peer !== undefined) return isOwner(peer) ? undefined : 403
  try {
    if (typeof connection?.admit === 'function') {
      const admitted = connection.admit(request)
      if (admitted === undefined) return 403
      if (admitted.rejection !== undefined) return admitted.rejection
      if (admitted.peer === undefined) return 403
      return isOwner(admitted.peer) ? undefined : 403
    }
    if (typeof connection?.requestRejection === 'function') return connection.requestRejection(request)
  } catch {
    return 403
  }
  return 403
}

/** Whether `peer` is the deployment owner's — the only principal that may edit a profile. */
function isOwner(peer: PeerLike): boolean {
  return peer.principal?.kind === 'owner'
}

/**
 * What to write when `admissionStatus` refused: the status and its one-line body.
 *
 * The bodies are the WebServer's own words for the same statuses (it writes
 * `unauthorized` / `authentication unavailable` / `forbidden` for 401 / 503 / 403 on
 * its own routes), so a caller cannot tell which layer refused it, and nothing here
 * says more than the harness already reveals.
 */
export function refusalBody(status: AdmissionStatus): string {
  return status === 401 ? 'unauthorized' : status === 503 ? 'authentication unavailable' : 'forbidden'
}
