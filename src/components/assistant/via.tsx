/**
 * "via assistant" beside the actor of a history entry an approved assistant
 * change wrote (REV-79; assistant 8). The person stays the actor.
 */
export function ViaAssistant() {
  return (
    <span className="via">
      <svg
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l.9-4.4A8 8 0 1 1 20 12z" />
      </svg>
      via assistant
    </span>
  );
}

/** Whether a history record carries the assistant marker. */
export const viaAssistant = (value: unknown) => value === "assistant";
