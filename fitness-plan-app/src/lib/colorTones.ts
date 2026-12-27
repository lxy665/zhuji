export const COLOR_TONES = [
  { id: 'blue', title: '跑道蓝', swatches: ['#5B9CFA', '#BDDDF9'], hue: 213, accentHue: 198, saturation: .72 },
  { id: 'red', title: '珊瑚红', swatches: ['#CF5456', '#E7A488'], hue: 2, accentHue: 21, saturation: .66 },
  { id: 'yellow', title: '日光黄', swatches: ['#C28D20', '#EBD188'], hue: 44, accentHue: 31, saturation: .67 },
  { id: 'green', title: '薄荷绿', swatches: ['#319778', '#8AD5B1'], hue: 157, accentHue: 129, saturation: .55 },
  { id: 'pink', title: '玫瑰粉', swatches: ['#C6538C', '#E9A6B6'], hue: 329, accentHue: 350, saturation: .61 },
  { id: 'purple', title: '雾紫', swatches: ['#815AC5', '#CAB2EE'], hue: 263, accentHue: 283, saturation: .57 },
  { id: 'prism', title: '棱镜炫彩', swatches: ['#7B65DD', '#64CDC8', '#F3AE91'], hue: 253, accentHue: 168, saturation: .65 },
  { id: 'cyber', title: '霓虹赛博', swatches: ['#9B48D0', '#EF6DC9', '#58CCD8'], hue: 289, accentHue: 194, saturation: .72 },
  { id: 'tech', title: '青蓝科技', swatches: ['#13859C', '#52BCD9'], hue: 191, accentHue: 215, saturation: .65 },
] as const;

export type ColorTone = typeof COLOR_TONES[number]['id'];
export type ColorToneStyle = typeof COLOR_TONES[number];

export function readColorTone(value: unknown): ColorTone {
  return COLOR_TONES.find(tone => tone.id === value)?.id ?? 'blue';
}

export function toneHex(hue: number, saturation: number, lightness: number): string {
  const h = ((hue % 360) + 360) % 360 / 30;
  const a = saturation * Math.min(lightness, 1 - lightness);
  const component = (offset: number) => {
    const k = (offset + h) % 12;
    const value = lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  };
  return '#' + component(0) + component(8) + component(4);
}
