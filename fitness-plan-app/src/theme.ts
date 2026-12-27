import { useAppColorScheme, useAppColorTone } from './lib/appearance';
import { COLOR_TONES, toneHex, type ColorTone, type ColorToneStyle } from './lib/colorTones';

export interface Palette {
  bg: string;
  card: string;
  cardAlt: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  border: string;
  primary: string;
  primaryFill: string;
  primaryText: string;
  primarySoft: string;
  success: string;
  successSoft: string;
  danger: string;
  dangerSoft: string;
  warning: string;
  warningSoft: string;
  glass: {
    surface: string;
    strong: string;
    edge: string;
    shadow: string;
    backdrop: string;
    highlight: string;
    scrim: string;
    modalTint: string;
    dialogSurface: string;
    optics?: {
      primaryButtonFill: string;
      selectedFill: string;
      selectedEdge: string;
      disabledFill: string;
      ambient: string;
    };
  };
}

const light: Palette = {
  bg: '#F5F7FA',
  card: '#FFFFFF',
  cardAlt: '#E7EDF5',
  text: '#142543',
  textSecondary: '#465C7D',
  textMuted: '#596F8F',
  border: '#CAD7E8',
  primary: '#265FAB',
  primaryFill: '#5396FAD6',
  primaryText: '#102E51',
  primarySoft: '#80B5FA9C',
  success: '#167341',
  successSoft: '#E4F6EA',
  danger: '#DC2626',
  dangerSoft: '#FDE8E8',
  warning: '#8B4A04',
  warningSoft: '#FDF1DC',
  glass: {
    surface: '#F9FCFF2A',
    strong: '#F8FCFF51',
    edge: '#FFFFFFC7',
    shadow: '#7292AE',
    backdrop: 'linear-gradient(154deg, #F9FAFC 0%, #EBF0F7 28%, #DCE7F5 55%, #E4EBF4 76%, #F5F7FA 100%)',
    highlight: 'linear-gradient(180deg, #FFFFFFDA 0%, #FFFFFF00 100%)',
    scrim: '#30446838',
    modalTint: '#EFF6FF9C',
    dialogSurface: '#F8FAFEF0',
    optics: {
      primaryButtonFill: '#579DFF61',
      selectedFill: '#6EADFF50',
      selectedEdge: '#4589D79C',
      disabledFill: '#CAD7E761',
      ambient: 'linear-gradient(112deg, #E7EEF700 5%, #E7EEF784 23%, #FFFFFF65 32%, #FFFFFF00 50%, #FFFFFF00 74%, #F7F9FC91 100%)',
    },
  },
};

const dark: Palette = {
  bg: '#111925',
  card: '#1C293D',
  cardAlt: '#24334C',
  text: '#F3F5F8',
  textSecondary: '#A2ACBA',
  textMuted: '#9BAECD',
  border: '#435675',
  primary: '#AFC7FF',
  primaryFill: '#45689FAD',
  primaryText: '#F4F7FF',
  primarySoft: '#436DA961',
  success: '#22C55E',
  successSoft: '#12301E',
  danger: '#F05252',
  dangerSoft: '#3A1A1A',
  warning: '#F0A33A',
  warningSoft: '#3A2A12',
  glass: {
    surface: '#23375439',
    strong: '#2339556A',
    edge: '#7F9FC182',
    shadow: '#070E1C',
    backdrop: 'linear-gradient(150deg, #111925 0%, #1B304D 35%, #29233F 68%, #121D2D 100%)',
    highlight: 'linear-gradient(180deg, #ADC7FF26 0%, #ADC7FF00 100%)',
    scrim: '#070E1C70',
    modalTint: '#202D43D9',
    dialogSurface: '#202D43F5',
    optics: {
      primaryButtonFill: '#3C69A5A6',
      selectedFill: '#77A5E15D',
      selectedEdge: '#A8C5F58A',
      disabledFill: '#54678555',
      ambient: 'linear-gradient(130deg, #44679424 0%, #44679400 44%, #32445D00 65%, #526EA224 100%)',
    },
  },
};

export const palette = { light, dark };

function colorVariant(base: Palette, tone: ColorToneStyle, night: boolean): Palette {
  if (tone.id === 'blue') return base;
  const { hue, accentHue, saturation } = tone;
  const from = (lightness: number, chroma: number = saturation) => toneHex(hue, chroma, lightness);
  const accent = (lightness: number, chroma: number = saturation) => toneHex(accentHue, chroma, lightness);
  const bg = from(night ? .105 : .966, night ? .26 : .42);
  const primary = from(night ? .78 : .34, night ? .82 : .68);
  const fill = from(night ? .40 : .62);
  const frost = from(night ? .22 : .975, .38);
  const edge = accent(night ? .71 : .87, .35);
  const strong = from(night ? .24 : .97, .42);
  return {
    ...base,
    bg, primary,
    card: from(night ? .17 : .988, .24),
    cardAlt: from(night ? .23 : .92, .36),
    text: from(night ? .958 : .17, .30),
    textSecondary: from(night ? .76 : .36, .23),
    textMuted: from(night ? .70 : .38, .22),
    border: from(night ? .38 : .78, .27),
    primaryFill: fill + (night ? 'AE' : 'C6'),
    primaryText: night ? '#F8F7FA' : from(.16, .56),
    primarySoft: from(night ? .54 : .73) + (night ? '57' : '68'),
    glass: {
      ...base.glass,
      surface: frost + (night ? '37' : '2A'),
      strong: strong + (night ? '6A' : '51'),
      edge: edge + (night ? '84' : '9C'),
      shadow: from(night ? .14 : .52, .32),
      backdrop: 'linear-gradient(151deg, ' + bg + ' 0%, ' + from(night ? .17 : .92, .40)
        + ' 43%, ' + accent(night ? .22 : .88, .43) + ' 76%, ' + bg + ' 100%)',
      scrim: from(night ? .06 : .27, .47) + (night ? '70' : '38'),
      modalTint: frost + (night ? 'D0' : '9C'),
      dialogSurface: frost + 'F0',
      optics: {
        primaryButtonFill: fill + (night ? 'A1' : '68'),
        selectedFill: from(night ? .61 : .69) + (night ? '54' : '50'),
        selectedEdge: from(night ? .74 : .49) + (night ? '84' : '7F'),
        disabledFill: from(night ? .40 : .72, .22) + '58',
        ambient: 'linear-gradient(124deg, ' + from(night ? .37 : .98) + '22 0%, '
          + from(night ? .23 : .97) + '00 46%, ' + accent(night ? .40 : .79) + '27 100%)',
      },
    },
  };
}

const tones = Object.fromEntries(COLOR_TONES.map(tone => [
  tone.id, { light: colorVariant(light, tone, false), dark: colorVariant(dark, tone, true) },
])) as Record<ColorTone, typeof palette>;

export function useColors(): Palette {
  const scheme = useAppColorScheme();
  const tone = useAppColorTone();
  return tones[tone][scheme];
}

export const radius = {
  sm: 10,
  md: 15,
  lg: 21,
  xl: 27,
  pill: 999,
};

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
};

export const font = {
  h1: 30,
  h2: 22,
  h3: 17,
  body: 15,
  small: 13,
  tiny: 11,
};