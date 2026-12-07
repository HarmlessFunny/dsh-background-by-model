/**
 * The RPC channel's fence — `pnpm check:admission`.
 *
 * This exists because the failure it guards is INVISIBLE. The route used to call
 * `connection.requestRejection`, 0.2.3-alpha.4 removed that method, and the throw
 * happened inside a route handler — where the WebServer's own catch turns it into an
 * empty `400`. Nothing logs, nothing crashes, and the panel can only render the
 * generic "the image host did not answer for that address" for every call. That is
 * exactly what a user saw when they pressed "use the recommended profile".
 *
 * So the decision is a pure function (./src/admission) and this is the harness that
 * pins it: every shape a running DSH can present, and the answer each one must get.
 * No socket, no Cordis, no WebServer — one array of cases, each with the reason it is
 * the right answer.
 *
 * Runs on plain `node` (≥ 22.6 strips the types itself), no dependency.
 */
import { admissionStatus, refusalBody } from '../src/admission.ts'
import type { Admitter, PeerLike } from '../src/admission.ts'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`)
}

/** The request every case hands the fence. Never inspected — only passed through. */
const REQUEST = { headers: { host: '127.0.0.1:3080' }, method: 'POST', url: '/dsh-background-by-model/x' }
const OWNER: PeerLike = { principal: { kind: 'owner' } }
const VIEWER: PeerLike = { principal: { kind: 'share-viewer' } }

/** One harness generation, as the fence sees it. */
const NEW_ADMIT: Admitter = { admit: () => ({ peer: OWNER }) }
const NEW_VIEWER: Admitter = { admit: () => ({ peer: VIEWER }) }
const NEW_REFUSE_401: Admitter = { admit: () => ({ rejection: 401 }) }
const NEW_REFUSE_503: Admitter = { admit: () => ({ rejection: 503 }) }
const NEW_EMPTY: Admitter = { admit: () => ({}) }
const OLD_ALLOW: Admitter = { requestRejection: () => undefined }
const OLD_DENY: Admitter = { requestRejection: () => 403 }
const NEITHER: Admitter = {}
const THROWS: Admitter = { admit: () => { throw new TypeError('connection.requestRejection is not a function') }, requestRejection: () => { throw new TypeError('nope') } }

console.log('--- 0.2.3+: admission happened before the handler, and the Peer is the answer ---')
// The primary path. Asking the service again would re-run a verifier that already
// answered, so the Peer's presence alone decides.
check('an owner Peer is let in', admissionStatus(NEW_ADMIT, REQUEST, OWNER) === undefined)
check('a non-owner Peer is refused', admissionStatus(NEW_ADMIT, REQUEST, VIEWER) === 403)
check('a Peer with no principal at all is refused', admissionStatus(NEW_ADMIT, REQUEST, {} as PeerLike) === 403)

console.log('\n--- the same generation, reached without a Peer ---')
check('admit answering a Peer lets it in', admissionStatus(NEW_ADMIT, REQUEST, undefined) === undefined)
check('admit answering a viewer refuses it', admissionStatus(NEW_VIEWER, REQUEST, undefined) === 403)
// The statuses are passed through rather than flattened: 401 and 503 mean different
// things to the caller, and the WebServer's own bodies distinguish them.
check('a rejection status is passed through', admissionStatus(NEW_REFUSE_401, REQUEST, undefined) === 401)
check('including 503, which is "the verifier is not up yet"', admissionStatus(NEW_REFUSE_503, REQUEST, undefined) === 503)
check('an admission with neither Peer nor rejection fails closed', admissionStatus(NEW_EMPTY, REQUEST, undefined) === 403)

console.log('\n--- 0.2.2 and earlier: the fence is ours to ask ---')
check('requestRejection undefined lets it in', admissionStatus(OLD_ALLOW, REQUEST, undefined) === undefined)
check('requestRejection 403 refuses it', admissionStatus(OLD_DENY, REQUEST, undefined) === 403)

console.log('\n--- the shapes that must never be a silent yes ---')
// The one that shipped: a fence that throws. It must be a refusal, not an exception
// the WebServer turns into an empty 400, and not a pass.
check('a fence that throws is a refusal', admissionStatus(THROWS, REQUEST, undefined) === 403)
check('a service with neither method is a refusal', admissionStatus(NEITHER, REQUEST, undefined) === 403)
check('no connection service at all is a refusal', admissionStatus(undefined, REQUEST, undefined) === 403)
// ...but a Peer still wins: on 0.2.3+ the route is fenced by the HOST, so a build
// that reached this code without the service would still have a valid admission.
check('and the Peer still decides when the service is absent',
  admissionStatus(undefined, REQUEST, OWNER) === undefined)

console.log('\n--- what a refusal writes ---')
// The WebServer's own words for the same statuses, so a caller cannot tell which
// layer refused it and nothing here reveals more than the harness does.
check('401 says unauthorized', refusalBody(401) === 'unauthorized')
check('403 says forbidden', refusalBody(403) === 'forbidden')
check('503 says authentication unavailable', refusalBody(503) === 'authentication unavailable')

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
