import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';

export type ButtonVariant = 'primary' | 'secondary' | 'danger';

export interface ButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'class' | 'type'> {
  variant?: ButtonVariant;
  type?: 'button' | 'submit';
}

// The label is the children.
export function Button({
  variant = 'secondary',
  type = 'button',
  ...rest
}: ButtonProps) {
  return <button {...rest} class={`button button--${variant}`} type={type} />;
}

export interface LinkButtonProps {
  href: string;
  variant?: ButtonVariant;
  hidden?: boolean;
  onClick?: (event: MouseEvent) => void;
  children?: ComponentChildren;
}

// A link that looks like a button, for actions that are navigation, such as
// opening the player. Being a link, it can be opened in a new tab or copied.
export function LinkButton({
  variant = 'secondary',
  ...rest
}: LinkButtonProps) {
  return <a {...rest} class={`button button--${variant}`} />;
}
