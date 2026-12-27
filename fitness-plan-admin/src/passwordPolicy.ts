export const passwordPolicyHint = '8–20 个字符，至少包含大写字母、小写字母、数字和符号中的三类。';

export function passwordLengthError(password: string): string | undefined {
  const length = [...password].length;
  if (length < 8 || length > 20) return '密码须为 8–20 个字符';
}

export function passwordPolicyError(password: string): string | undefined {
  const lengthError = passwordLengthError(password);
  if (lengthError) return lengthError;
  const classes = [/[A-Z]/, /[a-z]/, /[0-9]/, /[!-\/:-@[-`{-~]/];
  if (classes.filter(pattern => pattern.test(password)).length < 3) {
    return '密码至少包含大写字母、小写字母、数字和符号中的三类';
  }
}
