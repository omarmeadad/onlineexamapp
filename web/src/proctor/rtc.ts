/**
 * WebRTC between a student (publisher) and proctors (viewers).
 * Media goes browser-to-browser; the API only relays signalling over /api/live.
 *
 * Connection setup is "half-trickle":
 *  - each side waits briefly for its network candidates and sends them inside the offer/answer;
 *  - candidates found later are still sent, and the receiver queues any that arrive before it is
 *    ready (applying a candidate before the remote description is set would fail).
 * STUN is used so machines behind the same router (or different networks with simple NAT) can reach
 * each other. Strict networks (some campus/corporate) would additionally need a TURN relay.
 */
import { media } from "./media"
import type { Live, LiveMessage } from "./socket"

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }],
}

/** Resolves when candidate gathering completes or after `ms`, whichever comes first. */
function someCandidates(pc: RTCPeerConnection, ms = 1500) {
  if (pc.iceGatheringState === "complete") return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = () => {
      if (pc.iceGatheringState === "complete") { pc.removeEventListener("icegatheringstatechange", done); resolve() }
    }
    pc.addEventListener("icegatheringstatechange", done)
    setTimeout(resolve, ms)
  })
}

/** Wraps a peer connection with candidate queueing and trickling. */
function makePeer(sendCandidate: (c: RTCIceCandidateInit) => void) {
  const pc = new RTCPeerConnection(RTC_CONFIG)
  const pending: RTCIceCandidateInit[] = []
  let descriptionSent = false
  pc.onicecandidate = (e) => {
    // Candidates gathered before the description was sent are already inside it.
    if (e.candidate && descriptionSent) sendCandidate(e.candidate.toJSON())
  }
  return {
    pc,
    markSent() { descriptionSent = true },
    async addCandidate(c: RTCIceCandidateInit) {
      if (!pc.remoteDescription) pending.push(c)
      else await pc.addIceCandidate(c).catch(() => {})
    },
    async setRemote(d: RTCSessionDescriptionInit) {
      await pc.setRemoteDescription(d)
      for (const c of pending.splice(0)) await pc.addIceCandidate(c).catch(() => {})
    },
  }
}
type Peer = ReturnType<typeof makePeer>

/** Student side: answers every "watch" with an offer carrying camera, mic and screen. */
export function createPublisher(live: Live) {
  const peers = new Map<string, Peer>()

  const close = (viewer: string) => {
    peers.get(viewer)?.pc.close()
    peers.delete(viewer)
  }

  const offerTo = async (viewer: string) => {
    close(viewer)
    const peer = makePeer((candidate) => live.send({ type: "signal", to: viewer, data: { candidate } }))
    const { pc } = peer
    peers.set(viewer, peer)
    const streams: Record<string, string> = {}
    if (media.camera) {
      media.camera.getTracks().forEach((t) => pc.addTrack(t, media.camera!))
      streams.camera = media.camera.id
    }
    if (media.screen) {
      media.screen.getTracks().forEach((t) => pc.addTrack(t, media.screen!))
      streams.screen = media.screen.id
    }
    await pc.setLocalDescription(await pc.createOffer())
    await someCandidates(pc)
    if (peers.get(viewer) !== peer) return // replaced meanwhile
    live.send({ type: "signal", to: viewer, data: { sdp: pc.localDescription, streams } })
    peer.markSent()
  }

  return {
    async handle(m: LiveMessage) {
      if (m.type === "watch") await offerTo(m.viewer)
      else if (m.type === "unwatch") close(m.viewer)
      else if (m.type === "signal") {
        const peer = peers.get(m.from)
        if (!peer) return
        if (m.data?.sdp?.type === "answer" && peer.pc.signalingState === "have-local-offer") await peer.setRemote(m.data.sdp)
        else if (m.data?.candidate) await peer.addCandidate(m.data.candidate)
      }
    },
    /** Call after devices are restarted so viewers get the new tracks. */
    async refresh() {
      for (const v of [...peers.keys()]) await offerTo(v)
    },
    closeAll() {
      for (const v of [...peers.keys()]) close(v)
    },
  }
}

export type RemoteStreams = { camera?: MediaStream; screen?: MediaStream }
export type PeerState = "connecting" | "connected" | "failed"
export type PeerDiagnostics = { ice: string; connection: string; route?: string }

/** Proctor side: one connection per watched attempt. */
export function createViewer(
  live: Live,
  onStreams: (attemptId: string, s: RemoteStreams) => void,
  onState: (attemptId: string, s: PeerState, d: PeerDiagnostics) => void = () => {},
) {
  const peers = new Map<string, Peer & { student: string; streams: RemoteStreams; ids: Record<string, string> }>()

  const report = async (attemptId: string, pc: RTCPeerConnection) => {
    const d: PeerDiagnostics = { ice: pc.iceConnectionState, connection: pc.connectionState }
    if (pc.connectionState === "connected") {
      // Which route the media takes (host = same network, srflx = through the router, relay = TURN).
      const stats = await pc.getStats().catch(() => null)
      stats?.forEach((s) => {
        if (s.type === "candidate-pair" && s.state === "succeeded" && s.nominated) {
          const local = stats.get(s.localCandidateId)
          const remote = stats.get(s.remoteCandidateId)
          d.route = `${local?.candidateType ?? "?"} ↔ ${remote?.candidateType ?? "?"}`
        }
      })
    }
    const state: PeerState = pc.connectionState === "connected" ? "connected" : pc.connectionState === "failed" || pc.iceConnectionState === "failed" ? "failed" : "connecting"
    onState(attemptId, state, d)
  }

  return {
    watch(attemptId: string) {
      onState(attemptId, "connecting", { ice: "new", connection: "new" })
      live.send({ type: "watch", attemptId })
    },
    unwatch(attemptId: string) {
      live.send({ type: "unwatch", attemptId })
      peers.get(attemptId)?.pc.close()
      peers.delete(attemptId)
    },
    async handle(m: LiveMessage) {
      if (m.type !== "signal" || !m.attemptId) return
      const attemptId: string = m.attemptId
      if (m.data?.sdp?.type === "offer") {
        peers.get(attemptId)?.pc.close()
        const student = m.from as string
        const peer = makePeer((candidate) => live.send({ type: "signal", to: student, attemptId, data: { candidate } }))
        const entry = Object.assign(peer, { student, streams: {} as RemoteStreams, ids: (m.data.streams ?? {}) as Record<string, string> })
        peers.set(attemptId, entry)
        const { pc } = peer
        pc.onconnectionstatechange = () => report(attemptId, pc)
        pc.oniceconnectionstatechange = () => report(attemptId, pc)
        pc.ontrack = (e) => {
          const stream = e.streams[0]
          if (!stream) return
          if (stream.id === entry.ids.screen) entry.streams.screen = stream
          else entry.streams.camera = stream
          onStreams(attemptId, { ...entry.streams })
        }
        await peer.setRemote(m.data.sdp)
        await pc.setLocalDescription(await pc.createAnswer())
        await someCandidates(pc)
        if (peers.get(attemptId) !== entry) return
        live.send({ type: "signal", to: student, attemptId, data: { sdp: pc.localDescription } })
        peer.markSent()
      } else if (m.data?.candidate) {
        await peers.get(attemptId)?.addCandidate(m.data.candidate)
      }
    },
    closeAll() {
      for (const [id, p] of peers) {
        p.pc.close()
        live.send({ type: "unwatch", attemptId: id })
      }
      peers.clear()
    },
  }
}
