import { GADGET_ICON, GADGET_LABEL, type Gadget } from "./proctor/gadgets"

export type EventDetail = { device: Gadget; label?: string; confidence?: number } | null | undefined

/** Human-readable text for a monitoring event, e.g. "📱 Mobile phone detected (82%)". */
export function eventText(type: string, detail?: EventDetail) {
  if ((type === "GADGET_DETECTED" || type === "PHONE_DETECTED") && detail?.device) {
    const conf = detail.confidence ? ` (${Math.round(detail.confidence * 100)}% sure)` : ""
    return `${GADGET_ICON[detail.device]} ${GADGET_LABEL[detail.device]} detected${conf}`
  }
  if (type === "PHONE_DETECTED") return `${GADGET_ICON.PHONE} Mobile phone detected`
  if (type === "GADGET_DETECTED") return "Gadget detected"
  return type.replace(/_/g, " ").toLowerCase()
}

export const isGadget = (type: string) => type === "GADGET_DETECTED" || type === "PHONE_DETECTED"
