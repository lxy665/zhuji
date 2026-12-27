export function errorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /[\u4e00-\u9fff]/.test(message) ? message : fallback;
}
