"use client";
import { Severity } from "./page";

const SEVERITIES = ["critical", "high", "medium", "low"] as const;

/**
 * The severity of an incident being created: on the New incident page and in
 * Link to incident (REV-90). Nothing is preselected, because severity cannot
 * change later (incident operations 1).
 */
export function IncidentSeverityField({
  id,
  value,
  hint,
  missing,
  disabled,
  onChange,
}: {
  id: string;
  value: string;
  hint?: string;
  missing: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="f">
      <span className="lbl" id={`${id}-label`}>
        Severity
      </span>
      <div
        className="seg"
        role="radiogroup"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-help`}
      >
        {SEVERITIES.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={value === option}
            className={value === option ? "on" : undefined}
            disabled={disabled}
            onClick={() => onChange(option)}
          >
            <Severity value={option} />
          </button>
        ))}
      </div>
      <span className="help" id={`${id}-help`}>
        {hint ? `${hint} ` : ""}Severity cannot change after the incident is
        created.
      </span>
      {missing && (
        <span className="inc-field-error" role="alert">
          Choose a severity.
        </span>
      )}
    </div>
  );
}
