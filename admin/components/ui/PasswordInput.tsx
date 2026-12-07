"use client";

import { useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useLanguage } from "@/services/i18n";

/**
 * PasswordInput — the house password field for the screens that do not
 * use SettingsInput (login, password reset, FormModal forms): the
 * caller's exact className/style pass straight onto the input, so the
 * field looks identical to the plain input it replaces, and a
 * show/hide EYE toggle sits at the field's right edge (Ahsan's order:
 * every password field in the app carries the eye). The toggle flips
 * THIS field only between type="password" and type="text"; every other
 * attribute (value, onChange, autoComplete, required, autoFocus,
 * placeholder…) is forwarded untouched, so validation, autofill
 * semantics and form logic never change. The button is type="button"
 * so it can never submit the surrounding form.
 */
export default function PasswordInput({
  className = "",
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const { t } = useLanguage();
  const [showPassword, setShowPassword] = useState(false);

  return (
    <span className="relative block">
      <input
        {...props}
        type={showPassword ? "text" : "password"}
        className={`${className} pr-10`}
      />
      <button
        type="button"
        aria-label={t(showPassword ? "Hide password" : "Show password")}
        onClick={() => setShowPassword((visible) => !visible)}
        disabled={props.disabled}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-[var(--text-muted)] transition-colors hover:text-[var(--text)] disabled:opacity-50"
      >
        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </span>
  );
}
