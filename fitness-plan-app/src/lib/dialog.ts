import { Platform } from 'react-native';

export interface DialogChoice {
  text: string;
  value: string;
  danger?: boolean;
}

export type DialogRequest =
  | {
      id: number;
      kind: 'alert';
      success?: boolean;
      title: string;
      message?: string;
      confirmText: string;
      resolve: () => void;
    }
  | {
      id: number;
      kind: 'confirm';
      title: string;
      message?: string;
      confirmText: string;
      resolve: (ok: boolean) => void;
    }
  | {
      id: number;
      kind: 'choose';
      title: string;
      message?: string;
      choices: DialogChoice[];
      resolve: (value: string | null) => void;
    };

type Handler = (req: DialogRequest) => void;

let handler: Handler | null = null;
let seq = 0;

/** 由 DialogHost 注册；返回注销函数 */
export function setDialogHandler(next: Handler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

function show(req: DialogRequest): boolean {
  if (handler) {
    handler({ ...req, id: ++seq } as DialogRequest);
    return true;
  }
  return false;
}

export function notify(title: string, message?: string, success = false): void {
  const shown = show({ id: 0, kind: 'alert', title, message, success, confirmText: '知道了', resolve: () => {} });
  if (shown) return;
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.alert(message ? `${title}\n\n${message}` : title);
  }
}

export function confirmDialog(
  title: string,
  message: string,
  confirmText = '确定'
): Promise<boolean> {
  return new Promise((resolve) => {
    const shown = show({ id: 0, kind: 'confirm', title, message, confirmText, resolve });
    if (shown) return;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      resolve(window.confirm(`${title}\n\n${message}`));
      return;
    }
    resolve(false);
  });
}

export function chooseDialog(
  title: string,
  message: string,
  choices: DialogChoice[]
): Promise<string | null> {
  return new Promise((resolve) => {
    const shown = show({ id: 0, kind: 'choose', title, message, choices, resolve });
    if (shown) return;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const first = choices[0];
      if (!first) {
        resolve(null);
        return;
      }
      resolve(window.confirm(`${title}\n\n${message}\n\n确定：${first.text}`) ? first.value : null);
      return;
    }
    resolve(null);
  });
}