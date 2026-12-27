import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { LiquidAppearance } from './LiquidGlass';
import './styles.css';
import './crystal-theme.css';
import './glass-interactions.css';
import './liquid-glass.css';
import './dashboard-layout.css';

document.addEventListener('invalid', (event) => {
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement)) return;
  const validity = field.validity;
  let message = '输入格式不正确，请检查后重试。';
  if (validity.valueMissing) message = field instanceof HTMLSelectElement ? '请选择一项。' : '请填写此项。';
  else if (validity.typeMismatch && field instanceof HTMLInputElement && field.type === 'email') message = '请输入有效的邮箱地址。';
  else if (validity.tooShort && !(field instanceof HTMLSelectElement)) message = '至少输入 ' + field.minLength + ' 个字符。';
  else if (validity.tooLong && !(field instanceof HTMLSelectElement)) message = '最多输入 ' + field.maxLength + ' 个字符。';
  else if (validity.patternMismatch && field instanceof HTMLInputElement && field.autocomplete === 'one-time-code') {
    message = '请输入 6 位身份验证器验证码。';
  }
  field.setCustomValidity(message);
}, true);

document.addEventListener('input', (event) => {
  const field = event.target;
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement) {
    field.setCustomValidity('');
  }
});

createRoot(document.getElementById('root')!).render(
  <BrowserRouter><LiquidAppearance><App /></LiquidAppearance></BrowserRouter>,
);
