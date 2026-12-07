"use client";
import { Icon } from "../icons";
import type { AssistantController } from "./context";

/**
 * The rail tile that opens and closes the assistant panel (REV-79; assistant
 * 2). Kept apart from the panel so the panel's code loads only when the
 * assistant is on.
 */
export function AssistantTile({
  controller,
}: {
  controller: AssistantController;
}) {
  return (
    <button
      ref={controller.tile}
      type="button"
      className="rail-ai"
      aria-pressed={controller.open}
      aria-controls={controller.open ? "assistant" : undefined}
      aria-keyshortcuts="Control+/"
      title="Assistant (Ctrl+/)"
      onClick={(event) => controller.toggle(event.currentTarget)}
    >
      <Icon name="assistant" />
      <span>Assistant</span>
    </button>
  );
}
