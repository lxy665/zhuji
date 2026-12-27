import { GlassButton } from './LiquidGlass';
import { useId, useState, type InputHTMLAttributes } from 'react';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'id'> & { label: string };

export function PasswordField({ label, ...props }: Props) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const action = visible ? '隐藏密码' : '显示密码';
  return (
    <div className="password-field">
      <label htmlFor={id}>{label}</label>
      <div className="password-input">
        <input {...props} id={id} type={visible ? 'text' : 'password'} spellCheck={false} autoCapitalize="none" />
        <GlassButton type="button" shape="circle" opacity={.4} aria-label={action} aria-controls={id} title={action}
          disabled={props.disabled} onClick={() => setVisible((value) => !value)}>
          <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.65"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12c2.1-3.7 5.55-6 10-6s7.9 2.3 10 6c-2.1 3.7-5.55 6-10 6s-7.9-2.3-10-6Z" />
            <circle cx="12" cy="12" r="2.5" />
            {visible ? <path d="m3 3 18 18" /> : null}
          </svg>
        </GlassButton>
      </div>
    </div>
  );
}
