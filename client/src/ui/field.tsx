import type { InputHTMLAttributes, Ref, TargetedEvent } from 'preact';
import { useUniqueId } from './dom.js';

// The input's own attributes that the page uses.
interface InputProps {
  type: 'text' | 'file' | 'search' | 'password';
  name: string;
  placeholder?: string;
  autocomplete?: string;
  spellcheck?: boolean;
  inputMode?: 'text' | 'decimal' | 'numeric';
  // The phone keyboard's Enter key, e.g. "search" (step 6.3).
  enterkeyhint?: 'search' | 'go' | 'done';
  maxLength?: number;
  accept?: string;
  value?: string;
  disabled?: boolean;
  onInput?: (event: TargetedEvent<HTMLInputElement>) => void;
}

export interface FieldProps extends InputProps {
  label: string;
  help?: string;
  // Shown under the input; null or left out for none.
  error?: string | null;
  inputRef?: Ref<HTMLInputElement>;
}

// A labelled input with optional help text and an error line. The other
// props go to the input.
export function Field({
  label,
  help,
  error = null,
  inputRef,
  ...input
}: FieldProps) {
  const id = useUniqueId('field');
  const helpId = useUniqueId('help');
  const errorId = useUniqueId('error');
  const describedBy = [help ? helpId : null, error === null ? null : errorId]
    .filter(Boolean)
    .join(' ');
  return (
    <div class="field">
      <label class="field__label" for={id}>
        {label}
      </label>
      <input
        // Preact types an input by its type; any of these types fits.
        {...(input as InputHTMLAttributes<HTMLInputElement>)}
        ref={inputRef}
        id={id}
        class="field__input"
        aria-describedby={describedBy || undefined}
        aria-invalid={error !== null}
      />
      {help && (
        <p class="field__help" id={helpId}>
          {help}
        </p>
      )}
      <p class="field__error" id={errorId} role="alert" hidden={error === null}>
        {error ?? ''}
      </p>
    </div>
  );
}
