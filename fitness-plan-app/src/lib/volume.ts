export function volumeInTonnes(kg: string | number): string {
  return (Number(kg) / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 6 }) + ' 吨';
}
